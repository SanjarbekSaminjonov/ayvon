import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MessageTray} from 'resource:///org/gnome/shell/ui/messageTray.js';

const STYLE_CLASS = 'ayvon-banner';

/**
 * Lets notifications come out of the notch: it grows downwards and the banner slides
 * out with its lower edge.
 *
 * Only the place, the looks and the movement change. What is shown, when and for how
 * long is still up to the message tray of the shell. Its animations keep running, as it
 * waits for them to end, but only the opacity is left for them to change.
 */
export class Banners {
    /**
     * @param {Gio.Settings} settings
     * @param {Notch} notch
     */
    constructor(settings, notch) {
        this._settings = settings;
        this._notch = notch;
        this._tray = Main.messageTray;
        this._bin = this._tray._bannerBin;
        this._alignment = this._tray.bannerAlignment;
        this._attached = false; // the banner is in the notch, or on its way back
        this._showing = false;
        this._laterId = 0;

        const banners = this;
        this._injections = new InjectionManager();
        // Also called when the notification on the screen gets a new text
        this._injections.overrideMethod(MessageTray.prototype, '_updateShowingNotification',
            original => function (...args) {
                original.apply(this, args);
                banners._show();
            });
        this._injections.overrideMethod(MessageTray.prototype, '_hideNotification',
            original => function (...args) {
                banners._hide();
                original.apply(this, args);
                banners._holdStill();
            });

        // It unfolds under the pointer. Not right away: this comes in the middle of a layout.
        this._bin.connectObject('notify::height', () => {
            this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._laterId = 0;
                this._measure();
                return false;
            });
        }, this);
        notch.connectObject(
            'shape-changed', () => this._follow(),
            // For a full screen window
            'notify::visible', () => notch.visible || this._detach(), this);
        settings.connectObject(
            'changed::notch-notifications', () => this._sync(),
            'changed::move-clock', () => this._sync(), this);
        this._sync();
    }

    get _enabled() {
        return this._settings.get_boolean('notch-notifications') && this._notch.visible;
    }

    _sync() {
        if (!this._settings.get_boolean('notch-notifications'))
            this._detach();
        // On their own in the centre they would cover the notch
        else if (!this._attached)
            this._align();
    }

    _align() {
        if (this._enabled)
            this._tray.bannerAlignment = Clutter.ActorAlign.CENTER;
        else if (this._notch.visible && this._settings.get_boolean('move-clock'))
            this._tray.bannerAlignment = Clutter.ActorAlign.END;
        else
            this._tray.bannerAlignment = this._alignment;
    }

    _show() {
        const banner = this._tray._banner;
        if (!banner)
            return;
        if (!this._enabled) {
            this._detach();
            return;
        }
        this._align();
        this._attached = true;
        this._showing = true;
        banner.add_style_class_name(STYLE_CLASS);
        this._holdStill();
        this._measure();
    }

    _hide() {
        if (!this._attached)
            return;
        this._showing = false;
        this._notch.setBanner(null);
    }

    /** Takes the movement out of the animations of the shell. */
    _holdStill() {
        if (!this._attached)
            return;
        for (const [name, value] of [['y', 0], ['scale-x', 1], ['scale-y', 1]]) {
            const transition = this._bin.get_transition(name);
            transition?.set_from(value);
            transition?.set_to(value);
        }
    }

    _measure() {
        if (!this._showing)
            return;
        const [, , width, height] = this._bin.get_preferred_size();
        this._notch.setBanner([Math.ceil(width), Math.ceil(height)]);
    }

    /** Keeps the banner at the lower edge of the notch, and shows only what has come out. */
    _follow() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this._attached || !monitor)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const [width, height, content] = this._notch.shape;
        const [, , ownWidth, ownHeight] = this._bin.get_preferred_size();
        // The tray fills the work area, which a dock can make narrower on one side
        this._bin.translation_x = Math.round(monitor.x + monitor.width / 2 - area.x - area.width / 2);
        this._bin.translation_y = monitor.y + height - ownHeight - area.y;
        const visible = Math.max(0, Math.min(ownHeight, height - content));
        const shown = Math.min(width, ownWidth);
        this._bin.set_clip((ownWidth - shown) / 2, ownHeight - visible, shown, visible);
    }

    /** Leaves the banner to the shell. */
    _detach() {
        if (this._attached) {
            this._attached = false;
            this._showing = false;
            this._notch.setBanner(null);
            this._bin.translation_x = 0;
            this._bin.translation_y = 0;
            this._bin.remove_clip();
            this._tray._banner?.remove_style_class_name(STYLE_CLASS);
        }
        this._align();
    }

    destroy() {
        this._injections.clear();
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._bin.disconnectObject(this);
        this._notch.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._detach();
        this._tray.bannerAlignment = this._alignment;
    }
}
