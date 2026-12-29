import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
    formatDateWithCFormatString as formatDate, formatTime as formatClock,
} from 'resource:///org/gnome/shell/misc/dateUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ACCENT, CENTER, column, icon, label, pillButton, row} from './ui.js';

const DAY = 86400e3;
const AHEAD_DAYS = 7;

const clock = date => formatClock(date, {timeOnly: true});
const midnight = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function dayName(date) {
    const diff = Math.round((midnight(date) - midnight(new Date())) / DAY);
    if (diff <= 0)
        return _('Today');
    return diff === 1 ? _('Tomorrow') : formatDate(date, '%A');
}

function describe(event) {
    const allDay = event.end - event.date >= DAY &&
        event.date.getTime() === midnight(event.date).getTime() &&
        event.end.getTime() === midnight(event.end).getTime();
    return allDay
        ? _('%s, all day').format(dayName(event.date))
        : `${dayName(event.date)}, ${clock(event.date)} – ${clock(event.end)}`;
}

/**
 * Event source of the clock menu. A second one would change the time range of the
 * calendar server that both share, and break the clock menu.
 */
export function eventSource() {
    return Main.panel.statusArea.dateMenu?._eventSource ?? null;
}

/** An event that starts within an hour or has just started. */
export function soonEvent() {
    const now = Date.now();
    const event = eventSource()?.getEvents(new Date(now), new Date(now + 60 * 60e3))
        .find(e => e.date > now - 5 * 60e3 && e.end - e.date < DAY);
    return event ? {
        summary: event.summary || _('Untitled event'),
        minutes: Math.ceil((event.date - now) / 60e3),
    } : null;
}

export const CalendarPage = GObject.registerClass(
class AyvonCalendarPage extends St.BoxLayout {
    _init({close}) {
        super._init({
            style_class: 'ayvon-page',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._index = 0;
        this._source = eventSource();

        this._heading = label('', 'ayvon-title', {x_align: CENTER});
        this.add_child(this._heading);

        const middle = row('ayvon-event', {x_align: CENTER, y_expand: true, y_align: CENTER});
        middle.add_child(icon('x-office-calendar-symbolic', 40, {style: `color: ${ACCENT};`}));
        const text = column('ayvon-event-text', {y_align: CENTER});
        this._summary = label('', 'ayvon-song');
        this._summary.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._when = label('', 'ayvon-dim');
        text.add_child(this._summary);
        text.add_child(this._when);
        middle.add_child(text);
        this.add_child(middle);

        const actions = row('ayvon-actions', {x_align: CENTER});
        this._next = pillButton(_('Next'), () => {
            this._index++;
            this._sync();
        });
        const open = new St.Button({style_class: 'ayvon-ghost', label: _('Open Calendar'), can_focus: true});
        const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Calendar.desktop');
        open.visible = !!app;
        open.connect('clicked', () => {
            app.activate();
            close();
        });
        actions.add_child(this._next);
        actions.add_child(open);
        this.add_child(actions);

        this._source?.connectObject('changed', () => this._sync(), this);
        this.connect('notify::mapped', () => {
            if (this.mapped) {
                this._index = 0;
                this._sync();
            }
        });
        this._sync();
    }

    _upcoming() {
        const now = new Date();
        return (this._source?.getEvents(now, new Date(now.getTime() + AHEAD_DAYS * DAY)) ?? [])
            .filter(e => e.end > now);
    }

    _sync() {
        const events = this._upcoming();
        this._next.visible = events.length > 1;
        if (events.length) {
            this._index %= events.length;
            const event = events[this._index];
            const now = new Date();
            this._heading.text = event.date <= now ? _('Now') : _('Up next');
            if (events.length > 1)
                this._heading.text += `  ${this._index + 1}/${events.length}`;
            this._summary.text = event.summary || _('Untitled event');
            this._when.text = describe(event);
        } else {
            const today = new Date();
            this._index = 0;
            this._heading.text = formatDate(today, '%A');
            this._summary.text = formatDate(today, _('%B %-d'));
            this._when.text = _('No events in the coming days');
        }
    }
});
