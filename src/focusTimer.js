import GLib from 'gi://GLib';

import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

const MIN = 60;
const MAX = 180 * 60;

/**
 * Focus timer. Stores the wall-clock end time, so it stays correct while the
 * screen is locked or the computer is asleep.
 */
export class FocusTimer extends Signals.EventEmitter {
    constructor(store) {
        super();
        this._store = store;
        this._tickId = 0;
        if (this.running)
            this._startTicking();
    }

    get _state() {
        return this._store.data.timer;
    }

    get running() {
        return this._state.endsAt > 0;
    }

    /** Whether the timer was started: running or paused. */
    get active() {
        return this.running || this._state.remaining !== this._state.duration;
    }

    get remaining() {
        return this.running
            ? Math.max(0, Math.ceil((this._state.endsAt - Date.now()) / 1000))
            : this._state.remaining;
    }

    get duration() {
        return this._state.duration;
    }

    adjust(minutes) {
        const wasActive = this.active;
        const next = Math.min(MAX, Math.max(MIN, this.remaining + minutes * 60));
        if (this.running)
            this._state.endsAt = Date.now() + next * 1000;
        else
            this._state.remaining = next;
        if (!wasActive || next > this._state.duration)
            this._state.duration = next;
        this._changed();
    }

    toggle() {
        if (this.running) {
            this._state.remaining = Math.max(1, this.remaining);
            this._state.endsAt = 0;
            this._stopTicking();
        } else {
            this._state.endsAt = Date.now() + this._state.remaining * 1000;
            this._startTicking();
        }
        this._changed();
    }

    reset() {
        this._stopTicking();
        this._state.endsAt = 0;
        this._state.remaining = this._state.duration;
        this._changed();
    }

    _changed() {
        this._store.save();
        this.emit('changed');
    }

    _startTicking() {
        this._stopTicking();
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            if (this.remaining > 0) {
                this.emit('changed');
                return GLib.SOURCE_CONTINUE;
            }
            this._tickId = 0;
            this.reset();
            this.emit('finished');
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopTicking() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
    }

    destroy() {
        this._stopTicking();
        this.disconnectAll();
    }
}
