import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Makes room for the notch: moves the clock from the centre of the top bar to the
 * left, next to the workspace indicator, and puts it back when destroyed.
 */
export class ClockMover {
    constructor(settings) {
        this._settings = settings;
        this._home = null;
        settings.connectObject('changed::move-clock', () => this._sync(), this);
        // The panel is laid out again whenever the session mode changes
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        this._sync();
    }

    get _clock() {
        return Main.panel.statusArea.dateMenu?.container ?? null;
    }

    _sync() {
        if (this._settings.get_boolean('move-clock'))
            this._move();
        else
            this._restore();
    }

    _move() {
        const {_leftBox: left, _centerBox: center} = Main.panel;
        const clock = this._clock;
        // Not in the centre: hidden, or already moved by the user's own setup
        if (!clock || clock.get_parent() !== center)
            return;
        this._home ??= {
            index: center.get_children().indexOf(clock),
            bannerAlignment: Main.messageTray.bannerAlignment,
        };
        center.remove_child(clock);
        const workspaces = Main.panel.statusArea.activities?.container;
        if (workspaces?.get_parent() === left)
            left.insert_child_above(clock, workspaces);
        else
            left.insert_child_at_index(clock, 0);
        // Notifications would otherwise pop up over the notch
        Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
    }

    _restore() {
        if (!this._home)
            return;
        const {index, bannerAlignment} = this._home;
        this._home = null;
        Main.messageTray.bannerAlignment = bannerAlignment;

        const {_leftBox: left, _centerBox: center} = Main.panel;
        const clock = this._clock;
        if (clock?.get_parent() !== left)
            return;
        left.remove_child(clock);
        center.insert_child_at_index(clock, Math.min(index, center.get_n_children()));
    }

    destroy() {
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._restore();
    }
}
