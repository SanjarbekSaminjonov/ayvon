import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {ACCENT, Bars, CENTER, Cover, column, formatTime, icon, iconButton, label, row, setEnabled} from './ui.js';

const BAR_HEIGHTS = [10, 22, 34, 20, 40, 28, 44, 24, 36, 16, 30, 20, 26, 12];

export const MusicPage = GObject.registerClass(
class AyvonMusicPage extends St.Widget {
    _init({media, covers}) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._media = media;
        this._position = 0; // microseconds
        this._positionAt = 0; // monotonic time of that position
        this._pollId = 0;
        this._dragging = false;

        this._empty = column('ayvon-empty', {x_align: CENTER, y_align: CENTER});
        this._empty.add_child(icon('music-note-symbolic', 34, {x_align: CENTER, style: `color: ${ACCENT};`}));
        this._empty.add_child(label(_('Nothing is playing'), 'ayvon-title', {x_align: CENTER}));
        this._empty.add_child(label(_('Start music in a browser or a media player'), 'ayvon-dim', {x_align: CENTER}));
        this.add_child(this._empty);

        this._box = column('ayvon-music', {x_expand: true, y_expand: true});
        this.add_child(this._box);

        const top = row('ayvon-music-top', {x_expand: true});
        this._cover = new Cover(72, 14, covers);
        const coverButton = new St.Button({child: this._cover, accessible_name: _('Open the player'), y_align: CENTER});
        coverButton.connect('clicked', () => this._media.current?.raise());
        top.add_child(coverButton);
        const text = column('ayvon-music-text', {x_expand: true, y_align: CENTER});
        this._title = label('', 'ayvon-song');
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._artist = label('', 'ayvon-dim');
        this._artist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(this._title);
        text.add_child(this._artist);
        top.add_child(text);
        this._bars = new Bars({heights: BAR_HEIGHTS, width: 3, gap: 5});
        top.add_child(this._bars);
        this._box.add_child(top);

        const line = row('ayvon-seek', {x_expand: true});
        this._elapsed = label('0:00', 'ayvon-time');
        this._left = label('', 'ayvon-time ayvon-time-right');
        this._slider = new Slider(0);
        this._slider.y_align = CENTER;
        this._slider.add_style_class_name('ayvon-slider');
        this._slider.connect('drag-begin', () => (this._dragging = true));
        this._slider.connect('drag-end', () => this._seek());
        this._slider.connect('notify::value', () => {
            if (this._dragging)
                this._showTimes(this._slider.value * this._length);
        });
        line.add_child(this._elapsed);
        line.add_child(this._slider);
        line.add_child(this._left);
        this._box.add_child(line);

        const controls = row(null, {x_expand: true, y_expand: true, y_align: CENTER});
        const player = f => () => this._media.current && f(this._media.current);
        this._loop = iconButton('media-playlist-repeat-song-symbolic', 18, _('Repeat'), player(p => p.toggleLoop()));
        this._prev = iconButton('media-skip-backward-symbolic', 22, _('Previous'), player(p => p.previous()));
        this._play = iconButton('media-playback-start-symbolic', 22, _('Play / Pause'),
            player(p => p.playPause()), 'ayvon-play');
        this._next = iconButton('media-skip-forward-symbolic', 22, _('Next'), player(p => p.next()));
        this._mute = iconButton('audio-volume-high-symbolic', 18, _('Mute / Unmute'), () => this._toggleMute());
        for (const button of [this._loop, this._prev, this._play, this._next, this._mute]) {
            button.x_expand = true;
            controls.add_child(button);
        }
        this._box.add_child(controls);

        this._mixer = Volume.getMixerControl();
        this._mixer.connectObject(
            'state-changed', () => this._watchSink(),
            'default-sink-changed', () => this._watchSink(), this);
        this._watchSink();

        this._mediaIds = [
            media.connect('changed', () => this._sync()),
            media.connect('seeked', () => this._poll()),
        ];
        this.connect('notify::mapped', () => this._syncPolling());
        this.connect('destroy', () => this._onDestroy());
        this._sync();
    }

    get _length() {
        return this._media.current?.length ?? 0;
    }

    _sync() {
        const player = this._media.current;
        this._empty.visible = !player;
        this._box.visible = !!player;
        this._bars.setActive(!!player?.playing);
        if (player) {
            const track = `${player.busName}|${player.title}|${player.artist}`;
            if (track !== this._track) {
                this._track = track;
                this._position = 0;
                this._positionAt = GLib.get_monotonic_time();
            }
            this._title.text = player.title;
            this._artist.text = player.artist;
            this._cover.setUrl(player.artUrl);
            this._play.child.icon_name = player.playing
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            setEnabled(this._prev, player.canPrevious);
            setEnabled(this._next, player.canNext);
            setEnabled(this._loop, player.loop !== null);
            this._loop.child.style = player.loop && player.loop !== 'None'
                ? `color: ${ACCENT};` : null;
            this._slider.reactive = player.canSeek;
        }
        this._syncPolling();
    }

    _syncPolling() {
        const want = this.mapped && !!this._media.current;
        if (want) {
            this._poll();
            if (!this._pollId) {
                this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    this._poll();
                    return GLib.SOURCE_CONTINUE;
                });
            }
        } else if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }
    }

    async _poll() {
        const player = this._media.current;
        if (!player)
            return;
        let position;
        try {
            position = await player.getPosition();
        } catch {
            // The player does not report its position, so count it here
            const now = GLib.get_monotonic_time();
            position = this._position + (player.playing ? now - this._positionAt : 0);
        }
        if (this._destroyed || player !== this._media.current)
            return;
        this._position = position;
        this._positionAt = GLib.get_monotonic_time();
        if (!this._dragging) {
            this._slider.value = this._length ? Math.min(1, position / this._length) : 0;
            this._showTimes(position);
        }
    }

    _showTimes(position) {
        this._elapsed.text = formatTime(position / 1e6);
        this._left.text = this._length
            ? `−${formatTime((this._length - position) / 1e6)}` : _('live');
    }

    _seek() {
        this._dragging = false;
        const player = this._media.current;
        if (player?.canSeek)
            player.seekTo(Math.round(this._slider.value * player.length)).then(() => this._poll());
    }

    _watchSink() {
        this._sink?.disconnectObject(this);
        this._sink = this._mixer.get_default_sink();
        this._sink?.connectObject('notify::is-muted', () => this._syncMute(), this);
        this._syncMute();
    }

    _syncMute() {
        const muted = this._sink?.is_muted ?? false;
        this._mute.child.icon_name = muted
            ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic';
        this._mute.child.style = muted ? `color: ${ACCENT};` : null;
        setEnabled(this._mute, !!this._sink);
    }

    _toggleMute() {
        this._sink?.change_is_muted(!this._sink.is_muted);
    }

    _onDestroy() {
        this._destroyed = true;
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        this._mediaIds.forEach(id => this._media.disconnect(id));
        this._sink?.disconnectObject(this);
        this._mixer.disconnectObject(this);
    }
});
