import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {DropWatcher} from './dropWatcher.js';
import {CalendarPage, soonEvent} from './calendarPage.js';
import {ClipboardPage} from './clipboardPage.js';
import {FilesPage} from './filesPage.js';
import {MusicPage} from './musicPage.js';
import {StatsPage} from './statsPage.js';
import {TimerPage} from './timerPage.js';
import {WeatherPage} from './weatherPage.js';
import {CpuMeter, memory, Sensors} from './sensors.js';
import {Bars, CENTER, Cover, column, formatTime, icon, iconButton, label, px, row, themedIcon} from './ui.js';
import {describeCode} from './weather.js';

// Sizes at 100%, see px()
const WIDTH = 540;
const HEIGHT = 262;
const IDLE_WIDTH = 130;
const LIVE_MAX = 400;
const PEEK_WIDTH = 360;
const PEEK_EXTRA = 38;
const EAR = 10;

const OPEN_DELAY = 130;
const CLOSE_DELAY = 350;
const PEEK_TIME = 2600;
const MUSIC_HOLD = 4000;
const IDLE_INTERVAL = 3000;
const FACE_TICKS = 3; // weather and system status take turns every 9 seconds
const ALERT = '#ff7a5c';
const LEFT_TABS = 4; // the others and the settings button are on the right

// Titles are translated when the notch is built
const TABS = [
    ['music', 'Now playing', 'Music', 'music-note-symbolic', MusicPage],
    ['files', 'Shelf', 'Files', 'folder-symbolic', FilesPage],
    ['clipboard', 'Clipboard', 'Clipboard', 'edit-paste-symbolic', ClipboardPage],
    ['timer', 'Timer', 'Timer', 'timer-symbolic', TimerPage],
    ['weather', 'Weather', 'Weather', 'weather-few-clouds-symbolic', WeatherPage],
    ['calendar', 'Calendar', 'Calendar', 'x-office-calendar-symbolic', CalendarPage],
    ['stats', 'System status', 'System status', 'utilities-system-monitor-symbolic', StatsPage],
];

const percent = share => `${Math.round(share * 100)}%`;

/** Concave corner that blends the notch into the edge of the screen. */
function ear(left) {
    const area = new St.DrawingArea({width: px(EAR), height: px(EAR), y_align: Clutter.ActorAlign.START});
    area.connect('repaint', () => {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        cr.setSourceColor(area.get_theme_node().get_foreground_color());
        if (left) {
            cr.moveTo(0, 0);
            cr.arc(0, h, w, -Math.PI / 2, 0);
            cr.lineTo(w, 0);
        } else {
            cr.moveTo(w, 0);
            cr.arcNegative(w, h, w, -Math.PI / 2, -Math.PI);
            cr.lineTo(0, 0);
        }
        cr.closePath();
        cr.fill();
        cr.$dispose();
    });
    return area;
}

export const Notch = GObject.registerClass({
    Signals: {'shape-changed': {}},
},
class AyvonNotch extends St.Widget {
    _init({settings, store, shelf, timer, media, covers, weather, clipboard, openSettings}) {
        super._init({name: 'ayvonNotch', layout_manager: new Clutter.BinLayout()});
        this._settings = settings;
        this._shelf = shelf;
        this._timer = timer;
        this._media = media;
        this._weather = weather;
        this._open = false;
        this._tab = 'music';
        this._grab = null;
        this._typing = false;
        this._hoverId = 0;
        this._peekId = 0;
        this._holdId = 0;
        this._idleId = 0;
        this._banner = null;
        this._kind = null;
        this._face = 'weather';
        this._faceTicks = 0;
        this._autoTab = true;

        const strip = row(null, {
            x_expand: true,
            y_expand: true,
            x_align: CENTER,
            y_align: Clutter.ActorAlign.START,
        });
        this.add_child(strip);

        this._body = new St.Widget({
            style_class: 'ayvon-body',
            reactive: true,
            track_hover: true,
            accessible_name: _('Notch'),
            layout_manager: new Clutter.BinLayout(),
        });
        this._ears = [ear(true), ear(false)];
        strip.add_child(this._ears[0]);
        strip.add_child(this._body);
        strip.add_child(this._ears[1]);

        // The contents keep their size, the body only reveals more or less of them
        this._clip = new St.Widget({
            layout_manager: new Clutter.FixedLayout(),
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
        });
        this._body.add_child(this._clip);

        this._growth = new St.Adjustment({actor: this, lower: 0, upper: 1, value: 0});
        this._growth.connect('notify::value', () => this._grow());

        this._buildLive(covers);
        this._buildPeek();
        this._buildFull({
            store, shelf, timer, media, covers, weather, clipboard,
            close: () => this.close(),
            openSettings,
            reopen: () => this.open('files', true),
            peek: (...args) => this.peek(...args),
            startTyping: entry => this._startTyping(entry),
            stopTyping: () => this._stopTyping(),
        });

        this._body.connect('notify::hover', () => this._onHover());
        this._body.connect('button-press-event', () => this._onPress());
        this.connect('captured-event', (_a, event) => this._onCaptured(event));
        // Move between buttons with Tab and the arrow keys
        this.connect('key-press-event', (_a, event) =>
            global.focus_manager.navigate_from_event(event));
        this.connect('destroy', () => this._onDestroy());

        this._ids = [
            [weather, weather.connect('changed', () => this._syncLive())],
            [media, media.connect('changed', () => this._onMediaChanged())],
            [timer, timer.connect('changed', () => this._syncLive())],
            [timer, timer.connect('finished', () => this._onTimerFinished())],
            [shelf, shelf.connect('changed', () => this._syncLive())],
        ];

        this._drops = new DropWatcher({
            contains: (x, y) => this._contains(x, y),
            enter: () => {
                this.open('files');
                this._pages.files.setDropHint(true);
            },
            leave: () => {
                this._pages.files.setDropHint(false);
                this._scheduleClose();
            },
            drop: uris => {
                this._pages.files.setDropHint(false);
                const count = this._shelf.add(uris);
                if (!this._open && count)
                    this.peek('folder-symbolic', ngettext('%d file added to the shelf',
                        '%d files added to the shelf', count).format(count));
                this._scheduleClose(1500);
            },
        });

        settings.connectObject(
            'changed::transparency', () => this._syncBackground(),
            'changed::move-clock', () => this._syncBackground(), this);
        this._syncBackground();

        global.focus_manager.add_group(this);
        if (Meta.is_wayland_compositor?.() ?? true) {
            Main.layoutManager.addChrome(this, {trackFullscreen: true});
        } else {
            // On X11 the shell takes every click in the area of these actors, reactive or
            // not. That must be the body alone: this actor covers the space it opens into.
            Main.layoutManager.addChrome(this, {trackFullscreen: true, affectsInputRegion: false});
            Main.layoutManager.trackChrome(this._body, {affectsInputRegion: true});
        }
        Main.layoutManager.connectObject('monitors-changed', () => this._place(), this);
        Main.layoutManager.panelBox.connectObject('notify::height', () => this._place(), this);
        // Notifications come out of the notch, so they are drawn over it
        Main.uiGroup.set_child_below_sibling(this, Main.messageTray);
        this._place();
    }

    // --- Layout ------------------------------------------------------------

    _centered(actor) {
        actor.add_constraint(new Clutter.AlignConstraint({
            source: this._clip,
            align_axis: Clutter.AlignAxis.X_AXIS,
            factor: 0.5,
        }));
        this._clip.add_child(actor);
    }

    _buildLive(covers) {
        this._live = row('ayvon-live');
        this._liveCover = new Cover(20, 6, covers);
        this._liveIcon = icon('timer-symbolic', 16, {style_class: 'ayvon-accent'});
        this._liveTitle = label('', 'ayvon-live-title', {x_expand: true});
        this._liveTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._liveText = label('', 'ayvon-live-text ayvon-accent', {x_align: Clutter.ActorAlign.END});
        this._liveBars = new Bars({heights: [12, 16, 12], width: 2, gap: 3});

        // Weather and system status are stacked, so the notch keeps its width when they swap
        this._liveIdle = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._liveWeather = row('ayvon-live-stat', {x_expand: true, x_align: CENTER});
        this._liveWeatherIcon = icon('', 17, {style_class: 'ayvon-accent'});
        this._liveWeatherValue = label('', 'ayvon-live-text');
        this._liveWeatherText = label('', 'ayvon-live-name');
        for (const actor of [this._liveWeatherIcon, this._liveWeatherValue, this._liveWeatherText])
            this._liveWeather.add_child(actor);
        this._liveIdle.add_child(this._liveWeather);
        this._sensors = new Sensors();
        this._cpuMeter = new CpuMeter();
        this._liveStats = row('ayvon-live-stats', {x_expand: true, x_align: CENTER});
        const stat = (name, longest) => {
            const box = row('ayvon-live-stat');
            box.add_child(label(name, 'ayvon-live-name'));
            // An unseen label keeps room for the longest value, so that nothing moves
            const room = new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: CENTER});
            room.add_child(label(longest, 'ayvon-live-value', {opacity: 0}));
            const value = label('–', 'ayvon-live-value', {x_expand: true, x_align: Clutter.ActorAlign.START});
            room.add_child(value);
            box.add_child(room);
            this._liveStats.add_child(box);
            return value;
        };
        this._liveCpu = stat(_('CPU'), this._sensors.temperature === null ? '100%' : '100% · 88°');
        this._liveMemory = stat(_('RAM'), '88%');

        this._liveIdle.add_child(this._liveStats);
        for (const actor of [this._liveCover, this._liveIcon, this._liveTitle,
            this._liveText, this._liveBars, this._liveIdle])
            this._live.add_child(actor);
        this._live.connect('notify::mapped', () => this._syncIdleTick());
        this._centered(this._live);
    }

    _buildPeek() {
        this._peek = row('ayvon-peek', {width: px(PEEK_WIDTH), height: px(PEEK_EXTRA), opacity: 0, visible: false});
        this._peekIcon = icon('', 18, {style_class: 'ayvon-accent'});
        this._peekText = label('', 'ayvon-peek-text', {x_expand: true});
        this._peekText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._peek.add_child(this._peekIcon);
        this._peek.add_child(this._peekText);
        this._peekValue = label('', 'ayvon-peek-text');
        this._peek.add_child(this._peekValue);
        this._centered(this._peek);
    }

    _buildFull(context) {
        this._full = column('ayvon-full', {width: px(WIDTH), height: px(HEIGHT), opacity: 0, visible: false});
        const header = row('ayvon-header', {x_expand: true});
        this._tabButtons = {};
        this._pages = {};
        this._heading = new St.Button({
            style_class: 'ayvon-heading ayvon-accent', x_expand: true, x_align: CENTER, y_align: CENTER,
            accessible_name: _('Close the notch'),
        });
        this._heading.connect('clicked', () => this.close());

        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        TABS.forEach(([name, , title, iconName, Page], i) => {
            if (i === LEFT_TABS)
                header.add_child(this._heading);
            this._tabButtons[name] = iconButton(iconName, 18, _(title), () => {
                this._autoTab = false;
                this._select(name);
            }, 'ayvon-tab');
            header.add_child(this._tabButtons[name]);
            this._pages[name] = new Page(context);
            this._pages[name].visible = false;
            stack.add_child(this._pages[name]);
        });
        header.add_child(iconButton('emblem-system-symbolic', 18, _('Settings'), () => {
            this.close();
            context.openSettings();
        }, 'ayvon-tab'));
        this._full.add_child(header);
        this._full.add_child(stack);
        this._centered(this._full);
        this._select(this._tab);
    }

    _select(tab) {
        if (this._typing && tab !== this._tab)
            this._releaseGrab(); // the text field was on the other page
        this._tab = tab;
        if (this._grab)
            this._tabButtons[tab].grab_key_focus();
        for (const [name, title] of TABS) {
            const active = name === tab;
            const button = this._tabButtons[name];
            if (active) {
                button.add_style_class_name('ayvon-tab-active');
                this._heading.label = _(title);
            } else {
                button.remove_style_class_name('ayvon-tab-active');
            }
            this._pages[name].visible = active;
        }
        const page = this._pages[tab];
        page.remove_all_transitions();
        page.opacity = 0;
        page.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    // --- Position and size -------------------------------------------------

    _syncBackground() {
        // While the clock is kept in the centre, it must not show through the notch
        const transparency = this._settings.get_boolean('move-clock')
            ? this._settings.get_int('transparency') : 0;
        const color = `rgba(0, 0, 0, ${(1 - transparency / 100).toFixed(2)})`;
        this._body.style = `background-color: ${color};`;
        for (const area of this._ears) {
            area.style = `color: ${color};`;
            area.queue_repaint();
        }
    }

    _place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._panelHeight = Main.layoutManager.panelBox.height || px(32);
        const width = px(WIDTH + 2 * EAR + 80);
        this.set_position(monitor.x + Math.floor((monitor.width - width) / 2), monitor.y);
        this.set_size(width, px(HEIGHT + 60) + (this._banner?.[1] ?? 0));
        this._live.height = this._panelHeight;
        this._peek.y = this._panelHeight;
        this._liveKey = null;
        this._syncLive();
        this._resize(false);
    }

    /** Width, height, and the height of its own contents: a notification comes below them. */
    _targetSize() {
        let width = this._liveWidth;
        let height = this._panelHeight;
        if (this._open) {
            width = px(WIDTH);
            height = px(HEIGHT);
        } else if (this._peekId) {
            width = Math.max(px(PEEK_WIDTH), width);
            height += px(PEEK_EXTRA);
        }
        const [bannerWidth, bannerHeight] = this._banner ?? [0, 0];
        return [Math.max(width, bannerWidth), height + bannerHeight, height];
    }

    _resize(animate = true) {
        this._size = this._targetSize();
        const large = this._open || !!this._banner;
        if (large)
            this._body.add_style_class_name('ayvon-body-open');
        else
            this._body.remove_style_class_name('ayvon-body-open');
        this._growth.remove_transition('value');
        this._from = this._shown ?? this._size;
        this._growth.value = 0;
        this._growth.ease(1, {
            duration: animate ? (large ? 420 : 300) : 0,
            mode: large ? Clutter.AnimationMode.EASE_OUT_EXPO : Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    /** Whole pixels, and an even width: otherwise the centred contents tremble by a pixel. */
    _grow() {
        const [width, height, content] = this._size.map((size, i) =>
            this._from[i] + (size - this._from[i]) * this._growth.value);
        this._shown = [2 * Math.round(width / 2), Math.round(height), Math.round(content)];
        this._body.set_size(this._shown[0], this._shown[1]);
        this.emit('shape-changed');
    }

    /** What is on the screen now, see _targetSize(). */
    get shape() {
        return this._shown;
    }

    /**
     * Makes room for a notification below the contents.
     *
     * @param {number[]|null} size - width and height
     */
    setBanner(size) {
        const before = this._banner;
        if (`${size}` === `${before}`)
            return;
        this._banner = size;
        this.height = px(HEIGHT + 60) + (size?.[1] ?? 0);
        if (size && this._peekId) {
            this._clearPeek();
            this._fade(this._peek, false);
        }
        if (size && before) {
            // It unfolds on its own, the notch only keeps up
            this._size = this._targetSize();
            this._grow();
        } else {
            this._resize();
        }
    }

    _fade(actor, shown) {
        actor.remove_all_transitions();
        if (shown)
            actor.visible = true;
        actor.ease({
            opacity: shown ? 255 : 0,
            // At the same time, or the notch would go blank for a moment in between
            duration: shown ? 200 : 140,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => (actor.visible = shown),
        });
    }

    _contains(x, y) {
        const [bx, by] = this._body.get_transformed_position();
        const [width, height] = this._size;
        const margin = this._open ? 0 : px(24);
        const left = bx + (this._body.width - width) / 2;
        return this.visible && x >= left - margin && x < left + width + margin &&
            y >= by && y < by + height + margin;
    }

    // --- Collapsed ---------------------------------------------------------

    _onMediaChanged() {
        const playing = !!this._media.current?.playing;
        if (playing || !this._media.current) {
            this._clearHold();
        } else if (this._wasPlaying) {
            // Players stop for a moment between tracks: do not let the title flicker
            this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MUSIC_HOLD, () => {
                this._holdId = 0;
                this._syncLive();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._wasPlaying = playing;
        this._syncLive();
    }

    _clearHold() {
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
    }

    /** What the collapsed notch shows: music > timer > upcoming event > weather and system. */
    _syncLive() {
        const player = this._media.current;
        const timer = this._timer.running;
        const files = this._shelf.uris.length;
        const music = !!player && (player.playing || this._holdId > 0);
        const event = music || timer ? null : soonEvent();
        const kind = music ? 'music' : timer ? 'timer' : event ? 'event' : 'idle';
        const idleFiles = kind === 'idle' && files > 0;

        let title = '', text = '', iconKind = null;
        if (music) {
            title = GLib.markup_escape_text(player.title, -1);
            // Video sites often have the artist in the title already
            if (player.performer && !player.title.toLowerCase().includes(player.performer.toLowerCase()))
                title += `  <span alpha="60%">${GLib.markup_escape_text(player.performer, -1)}</span>`;
            this._liveCover.setUrl(player.artUrl);
        } else if (event) {
            title = GLib.markup_escape_text(event.summary, -1);
            text = event.minutes > 0 ? _('%d min').format(event.minutes) : _('now');
            iconKind = 'calendar';
        }
        if (timer) {
            text = formatTime(this._timer.remaining);
            iconKind = 'timer';
        } else if (idleFiles) {
            text = `${files}`;
            iconKind = 'files';
        }

        this._liveCover.visible = music;
        this._liveBars.visible = music && !timer;
        this._liveBars.setActive(!!player?.playing);
        this._liveIdle.visible = kind === 'idle';
        const sky = this._syncWeather();
        this._liveTitle.visible = !!title;
        if (title !== this._title) {
            this._title = title;
            this._liveTitle.clutter_text.set_markup(title);
        }
        this._liveText.visible = !!text;
        this._liveText.text = text;
        this._liveText.x_expand = kind === 'timer';
        this._liveIcon.visible = !music && !!iconKind;
        if (iconKind) {
            this._liveIcon.gicon = themedIcon({
                calendar: 'x-office-calendar-symbolic',
                timer: 'timer-symbolic',
                files: 'folder-symbolic',
            }[iconKind]);
        }

        this._fitLive([kind, title, iconKind, text.length, kind === 'idle' ? sky : ''].join('|'));
        if (kind !== this._kind) {
            this._kind = kind;
            // Open the page of whatever is being shown
            const tab = {music: 'music', timer: 'timer', event: 'calendar'}[kind] ??
                (player ? 'music' : this._face);
            this._autoTab = true;
            if (!this._open && tab !== this._tab)
                this._select(tab);
        }
        this._syncIdleTick();
    }

    /** Updates the weather face; without data only the system status is shown. */
    _syncWeather() {
        const {data} = this._weather;
        this._liveWeather.visible = !!data;
        let text = '';
        if (data) {
            const [iconName, summary] = describeCode(data.code, data.isDay);
            this._liveWeatherIcon.icon_name = iconName;
            this._liveWeatherValue.text = this._weather.formatTemperature(data.temperature);
            this._liveWeatherText.text = summary;
            text = `${this._liveWeatherValue.text} ${summary}`;
        }
        const face = data ? this._wantedFace ?? 'weather' : 'stats';
        if (face !== this._face || !this._faceShown)
            this._showFace(face);
        return text;
    }

    _showFace(face) {
        const animate = this._faceShown && this._live.mapped;
        this._face = face;
        this._faceShown = true;
        this._faceTicks = 0;
        for (const [name, actor] of [['weather', this._liveWeather], ['stats', this._liveStats]]) {
            const shown = name === face;
            actor.remove_all_transitions();
            if (shown && animate)
                actor.translation_y = px(10);
            actor.ease({
                opacity: shown ? 255 : 0,
                translation_y: shown ? 0 : -px(10),
                duration: animate ? 350 : 0,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        // Unless the user picked a page, open the one that is being shown
        if (this._kind === 'idle' && this._autoTab && !this._open && !this._media.current)
            this._select(face);
    }

    /** Fits the notch to the text inside. */
    _fitLive(key) {
        if (key === this._liveKey)
            return;
        this._liveKey = key;
        this._live.width = -1;
        const [, natural] = this._live.get_preferred_width(-1);
        this._liveWidth = Math.min(px(LIVE_MAX), Math.max(px(IDLE_WIDTH), 2 * Math.ceil(natural / 2)));
        this._live.width = this._liveWidth;
        if (!this._open && this._size)
            this._resize();
    }

    _syncIdleTick() {
        const want = this._live.mapped && (this._kind === 'idle' || this._kind === 'event');
        if (want && !this._idleId) {
            this._weather.refresh();
            this._updateStats();
            this._idleId = GLib.timeout_add(GLib.PRIORITY_LOW, IDLE_INTERVAL, () => {
                this._weather.refresh();
                this._updateStats();
                if (++this._faceTicks >= FACE_TICKS) {
                    this._faceTicks = 0;
                    this._wantedFace = this._face === 'weather' ? 'stats' : 'weather';
                }
                this._syncLive();
                return this._idleId ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
            });
        } else if (!want && this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
    }

    _updateStats() {
        const show = (actor, text, alert) => {
            actor.text = text;
            actor.style = alert ? `color: ${ALERT};` : null;
        };
        const cpu = this._cpuMeter.sample();
        const {used, total} = memory();
        const {temperature} = this._sensors;
        // Together with the load: on its own the temperature looks like the weather
        show(this._liveCpu, [cpu === null ? '–' : percent(cpu), temperature === null ? '' : `${temperature}°`]
            .filter(Boolean).join(' · '), cpu >= 0.9 || temperature >= 85);
        show(this._liveMemory, percent(used / total), used / total >= 0.9);
    }

    /** Grows for a moment to show a short message. */
    peek(iconName, text, value = '') {
        this._peekIcon.gicon = themedIcon(iconName);
        this._peekText.text = text;
        this._peekValue.text = value;
        this._peekValue.visible = !!value;
        if (this._open || this._banner)
            return;
        this._clearPeek();
        this._peekId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PEEK_TIME, () => {
            this._peekId = 0;
            if (!this._open) {
                this._fade(this._peek, false);
                this._resize();
            }
            return GLib.SOURCE_REMOVE;
        });
        this._fade(this._peek, true);
        this._resize();
    }

    _clearPeek() {
        if (this._peekId)
            GLib.source_remove(this._peekId);
        this._peekId = 0;
    }

    _onTimerFinished() {
        const minutes = Math.round(this._timer.duration / 60);
        this.peek('timer-symbolic', _('Timer finished: %d min').format(minutes));
        global.display.get_sound_player().play_from_theme('complete', _('Focus timer finished'), null);
        this._source?.destroy();
        const source = this._source = new MessageTray.Source({title: 'Ayvon', icon: themedIcon('timer-symbolic')});
        source.connect('destroy', () => (this._source = null));
        Main.messageTray.add(source);
        source.addNotification(new MessageTray.Notification({
            source,
            title: _('Focus timer finished'),
            body: ngettext('%d minute is up. Take a short break.',
                '%d minutes are up. Take a short break.', minutes).format(minutes),
        }));
    }

    // --- Opening and closing -----------------------------------------------

    get isOpen() {
        return this._open;
    }

    /** @param {boolean} pinned - stay open even when the pointer is elsewhere */
    open(tab = this._tab, pinned = false) {
        this._cancelHover();
        this._pinned = pinned;
        if (tab !== this._tab)
            this._select(tab);
        if (this._open)
            return;
        this._open = true;
        this._clearPeek();
        this._fade(this._live, false);
        this._fade(this._peek, false);
        this._fade(this._full, true);
        this._resize();
    }

    close() {
        this._cancelHover();
        this._releaseGrab();
        if (!this._open)
            return;
        this._open = false;
        this._pinned = false;
        // Do not reopen right away if the pointer is still there
        this._ignoreHover = this._body.hover;
        this._fade(this._full, false);
        this._fade(this._live, true);
        this._resize();
    }

    /**
     * From the keyboard: opens and takes the focus, Esc closes.
     *
     * @param {string} [tab] - page to open, else the last one
     */
    toggle(tab = this._tab) {
        if (this._open && tab === this._tab) {
            this.close();
            return;
        }
        this.open(tab, true);
        this._takeGrab();
        if (!this._pages[tab].takeFocus?.())
            this._tabButtons[tab].grab_key_focus();
    }

    _onPress() {
        if (this._open)
            return Clutter.EVENT_PROPAGATE;
        this.open();
        return Clutter.EVENT_STOP;
    }

    _onHover() {
        this._cancelHover();
        if (!this._body.hover) {
            this._ignoreHover = false;
            this._scheduleClose();
        } else if (!this._open && !this._ignoreHover && !this._isBelowPanel() && this._settings.get_boolean('open-on-hover')) {
            this._hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, OPEN_DELAY, () => {
                this._hoverId = 0;
                this.open();
                return GLib.SOURCE_REMOVE;
            });
        } else if (this._open) {
            this._pinned = false;
        }
    }

    /** The notch can grow under a resting pointer when a notification comes. */
    _isBelowPanel() {
        return !!this._banner && global.get_pointer()[1] >= this.y + this._panelHeight;
    }

    _scheduleClose(delay = CLOSE_DELAY) {
        this._cancelHover();
        if (!this._open)
            return;
        this._hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            const [x, y, modifiers] = global.get_pointer();
            // Wait for the button to be released, a slider may be dragged
            if (modifiers & Clutter.ModifierType.BUTTON1_MASK)
                return GLib.SOURCE_CONTINUE;
            // Over a notification, which is not a part of the notch: wait for the pointer to leave
            if (this._banner && !this._pinned && !this._grab && !this._body.hover && this._contains(x, y))
                return GLib.SOURCE_CONTINUE;
            this._hoverId = 0;
            if (!this._pinned && !this._grab && !this._contains(x, y))
                this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelHover() {
        if (this._hoverId)
            GLib.source_remove(this._hoverId);
        this._hoverId = 0;
    }

    // --- Keyboard ----------------------------------------------------------

    _takeGrab() {
        // Only reactive actors get key events. The rest of the time this one is not
        // reactive, or the empty space around the notch would block clicks to windows.
        this.reactive = true;
        this._grab ??= Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
    }

    _releaseGrab() {
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        this._typing = false;
        this.reactive = false;
        Main.popModal(grab);
    }

    /** Opened with the pointer, the notch leaves the keyboard to windows; a text field needs it. */
    _startTyping(entry) {
        this._typing = !this._grab;
        this._takeGrab();
        entry.grab_key_focus();
    }

    _stopTyping() {
        if (this._typing) {
            this._releaseGrab();
            this._scheduleClose();
        } else if (this._grab) {
            // Unless another page has the focus by now
            const focus = global.stage.key_focus;
            if (!focus || !this._pages[this._tab].contains(focus))
                this._tabButtons[this._tab].grab_key_focus();
        }
    }

    _onCaptured(event) {
        if (!this._grab)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            if (!this._pages[this._tab].goBack?.())
                this.close();
            return Clutter.EVENT_STOP;
        }
        if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) &&
            !this._body.contains(global.stage.get_event_actor(event))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onDestroy() {
        this._growth.remove_transition('value'); // would resize what is already gone
        this._cancelHover();
        this._clearPeek();
        this._clearHold();
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._releaseGrab();
        this._source?.destroy();
        global.focus_manager.remove_group(this);
        this._drops.destroy();
        this._ids.forEach(([source, id]) => source.disconnect(id));
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        // Finishes the pending layout. Destroyed before its first frame, the notch would
        // otherwise stay in the queue of the stage, which then lays out a dead actor.
        this.get_allocation_box();
    }
});
