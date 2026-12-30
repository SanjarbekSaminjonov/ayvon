import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

export const CENTER = Clutter.ActorAlign.CENTER;

/**
 * Pixels on the stage for a size at 100%. The shell scales what is in the stylesheet and
 * icon sizes on its own, but not the sizes that are set on actors.
 */
export function px(size) {
    return size * St.ThemeContext.get_for_stage(global.stage).scaleFactor;
}

export function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const mm = Math.floor(s / 60) % 60;
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

export function label(text, styleClass, params = {}) {
    return new St.Label({text, style_class: styleClass, y_align: CENTER, ...params});
}

// Only the Yaru theme of Ubuntu has these icons, other themes show the similar one
const SIMILAR_ICONS = {
    'music-note-symbolic': 'audio-x-generic-symbolic',
    'timer-symbolic': 'alarm-symbolic',
    'utilities-system-monitor-symbolic': 'power-profile-performance-symbolic',
};

export function themedIcon(name) {
    return Gio.ThemedIcon.new_from_names([name, SIMILAR_ICONS[name]].filter(Boolean));
}

export function icon(name, size, params = {}) {
    return new St.Icon({
        gicon: name ? themedIcon(name) : null,
        icon_size: size,
        y_align: CENTER,
        ...params,
    });
}

export function row(styleClass, params = {}) {
    return new St.BoxLayout({style_class: styleClass, ...params});
}

export function column(styleClass, params = {}) {
    return makeVertical(new St.BoxLayout({style_class: styleClass, ...params}));
}

/** St.BoxLayout itself has no `orientation` before GNOME 48, but its layout manager does. */
export function makeVertical(box) {
    box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
    return box;
}

export function iconButton(iconName, size, accessibleName, onClick, styleClass = 'ayvon-icon-button') {
    const button = new St.Button({
        style_class: styleClass,
        child: icon(iconName, size, {x_align: CENTER}),
        accessible_name: accessibleName,
        can_focus: true,
        x_align: CENTER,
        y_align: CENTER,
    });
    button.connect('clicked', onClick);
    return button;
}

/** Primary button. */
export function pillButton(text, onClick) {
    const button = new St.Button({
        style_class: 'ayvon-pill',
        label: text,
        can_focus: true,
        x_align: CENTER,
        y_align: CENTER,
    });
    button.connect('clicked', onClick);
    return button;
}

/** Adds or removes a style class. */
export function setStyleClass(actor, name, active) {
    if (active)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

export function setEnabled(actor, enabled) {
    actor.reactive = enabled;
    actor.can_focus = enabled;
    actor.opacity = enabled ? 255 : 70;
}

const FRAME = 33; // ms

/**
 * "Now playing" bars. Purely decorative, not a spectrum: each bar follows the sum
 * of two slow sine waves and shrinks to a dot when paused.
 */
export const Bars = GObject.registerClass(
class AyvonBars extends St.DrawingArea {
    _init(sizes) {
        const heights = sizes.heights.map(px);
        const width = px(sizes.width);
        const gap = px(sizes.gap);
        super._init({
            width: heights.length * width + (heights.length - 1) * gap,
            height: Math.max(...heights),
            x_align: CENTER,
            y_align: CENTER,
            style_class: 'ayvon-accent',
        });
        this._heights = heights;
        this._lineWidth = width;
        this._gap = gap;
        this._active = false;
        this._level = 0; // 0: dots, 1: full motion
        this._time = 0; // seconds
        this._frameId = 0;
        this.connect('repaint', () => this._draw());
        this.connect('notify::mapped', () => this._sync());
        this.connect('destroy', () => this._stop());
    }

    setActive(active) {
        if (this._active === active)
            return;
        this._active = active;
        this._sync();
    }

    _sync() {
        const target = this._active ? 1 : 0;
        if (!this.mapped || !St.Settings.get().enable_animations) {
            this._stop();
            this._level = target;
            this.queue_repaint();
        } else if (!this._frameId && (this._active || this._level > 0)) {
            this._last = GLib.get_monotonic_time();
            this._frameId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FRAME, () => this._step());
        }
    }

    _step() {
        const now = GLib.get_monotonic_time();
        const dt = Math.min(0.1, (now - this._last) / 1e6);
        this._last = now;
        this._time += dt;
        const target = this._active ? 1 : 0;
        this._level += (target - this._level) * (1 - Math.exp(-dt / 0.25));
        this.queue_repaint();
        if (this._active || this._level > 0.01)
            return GLib.SOURCE_CONTINUE;
        this._level = 0;
        this._frameId = 0;
        return GLib.SOURCE_REMOVE;
    }

    _stop() {
        if (this._frameId)
            GLib.source_remove(this._frameId);
        this._frameId = 0;
    }

    _draw() {
        const cr = this.get_context();
        const middle = this.get_surface_size()[1] / 2;
        const w = this._lineWidth;
        cr.setSourceColor(this.get_theme_node().get_foreground_color());
        cr.setLineWidth(w);
        cr.setLineCap(Cairo.LineCap.ROUND);
        this._heights.forEach((height, i) => {
            const wave = 0.5 + 0.32 * Math.sin(this._time * 3 + i * 2.1) +
                0.18 * Math.sin(this._time * 1.9 + i * 1.3);
            const half = (height - w) / 2 * this._level * (0.2 + 0.8 * wave);
            const x = i * (w + this._gap) + w / 2;
            cr.moveTo(x, middle - half);
            cr.lineTo(x, middle + half + 0.01); // zero-length lines are not drawn
        });
        cr.stroke();
        cr.$dispose();
    }
});

/** Rounded cover art, or a note icon when there is none. */
export const Cover = GObject.registerClass(
class AyvonCover extends St.Bin {
    _init(size, radius, cache) {
        super._init({
            style_class: 'ayvon-cover',
            width: px(size),
            height: px(size),
            y_align: CENTER,
        });
        this._radius = radius;
        this._cache = cache;
        this._url = null;
        this.connect('destroy', () => (this._destroyed = true));
        this.child = icon('music-note-symbolic', Math.round(size * 0.45), {x_align: CENTER});
        this._setPath(null);
    }

    _setPath(path) {
        const image = path
            ? `background-image: url("${GLib.filename_to_uri(path, null)}");` : '';
        this.style = `border-radius: ${this._radius}px; ${image}`;
        this.child.visible = !path;
    }

    setUrl(url) {
        if (url === this._url)
            return;
        this._url = url;
        const apply = path => {
            // The track may have changed while the image was loading
            if (this._url === url && !this._destroyed)
                this._setPath(path);
        };
        this._cache.resolve(url).then(apply, () => apply(null));
    }
});
