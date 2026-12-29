import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {CENTER, formatTime, iconButton, label, pillButton, row, setEnabled} from './ui.js';

export const TimerPage = GObject.registerClass(
class AyvonTimerPage extends St.BoxLayout {
    _init({timer}) {
        super._init({
            style_class: 'ayvon-page',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._timer = timer;
        this.add_child(label(_('Focus timer'), 'ayvon-title', {x_align: CENTER}));

        const middle = row('ayvon-timer-row', {x_align: CENTER, y_expand: true, y_align: CENTER});
        const step = minutes => {
            const button = new St.Button({
                style_class: 'ayvon-round',
                label: minutes > 0 ? `+${minutes}` : `−${-minutes}`,
                can_focus: true,
                y_align: CENTER,
            });
            button.connect('clicked', () => timer.adjust(minutes));
            return button;
        };
        this._time = label('', 'ayvon-clock');
        middle.add_child(step(-5));
        middle.add_child(this._time);
        middle.add_child(step(5));
        this.add_child(middle);

        const actions = row('ayvon-actions', {x_align: CENTER});
        this._start = pillButton('', () => timer.toggle());
        this._reset = iconButton('view-refresh-symbolic', 16, _('Reset'), () => timer.reset(), 'ayvon-round');
        actions.add_child(this._start);
        actions.add_child(this._reset);
        this.add_child(actions);

        const id = timer.connect('changed', () => this._sync());
        this.connect('destroy', () => timer.disconnect(id));
        this._sync();
    }

    _sync() {
        this._time.text = formatTime(this._timer.remaining);
        if (this._timer.running)
            this._start.label = _('Pause');
        else
            this._start.label = this._timer.active ? _('Resume') : _('Start');
        setEnabled(this._reset, this._timer.active);
    }
});
