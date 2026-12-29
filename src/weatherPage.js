import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
    formatDateWithCFormatString as formatDate, formatTime as formatClock,
} from 'resource:///org/gnome/shell/misc/dateUtils.js';

import {ACCENT, CENTER, column, icon, label, row} from './ui.js';
import {degrees, describeAir, describeCode} from './weather.js';

const RAIN_FROM = 20; // percent; lower chances are hidden unless the code itself means rain
const WET_CODE = 51; // WMO codes from here on are precipitation

/** Local time of the city, in the user's 12 or 24 hour format. */
const clock = time => formatClock(new Date(time), {timeOnly: true});

export const WeatherPage = GObject.registerClass(
class AyvonWeatherPage extends St.Widget {
    _init({weather}) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._weather = weather;

        this._empty = column('ayvon-empty', {x_align: CENTER, y_align: CENTER});
        this._empty.add_child(icon('weather-few-clouds-symbolic', 34, {x_align: CENTER, style: `color: ${ACCENT};`}));
        this._emptyText = label('', 'ayvon-title', {x_align: CENTER});
        this._empty.add_child(this._emptyText);
        this.add_child(this._empty);

        this._box = column('ayvon-page ayvon-weather', {x_expand: true, y_expand: true});
        const top = row('ayvon-weather-top', {x_expand: true});
        this._icon = icon('', 50, {style: `color: ${ACCENT};`});
        this._temperature = label('', 'ayvon-weather-now');
        const text = column('ayvon-event-text', {x_expand: true, y_align: CENTER});
        this._summary = label('', 'ayvon-title');
        this._feels = label('', 'ayvon-dim');
        text.add_child(this._summary);
        text.add_child(this._feels);
        const details = column('ayvon-event-text', {y_align: CENTER});
        this._air = label('', 'ayvon-dim', {x_align: Clutter.ActorAlign.END});
        this._humidity = label('', 'ayvon-dim', {x_align: Clutter.ActorAlign.END});
        details.add_child(this._air);
        details.add_child(this._humidity);
        for (const actor of [this._icon, this._temperature, text, details])
            top.add_child(actor);
        this._box.add_child(top);

        this._forecast = row('ayvon-forecast', {x_expand: true, y_expand: true, y_align: CENTER});
        this._box.add_child(this._forecast);
        // Attribution is required by the Open-Meteo licence (CC BY 4.0)
        this._source = label('', 'ayvon-credit', {x_align: CENTER});
        this._box.add_child(this._source);
        this.add_child(this._box);

        const id = weather.connect('changed', () => this._sync());
        this.connect('destroy', () => weather.disconnect(id));
        this.connect('notify::mapped', () => {
            if (this.mapped) {
                weather.refresh();
                this._sync();
            }
        });
        this._sync();
    }

    _sync() {
        const {data, city} = this._weather;
        this._empty.visible = !data;
        this._box.visible = !!data;
        if (!data) {
            if (!this._weather.enabled)
                this._emptyText.text = _('Weather is turned off in the settings');
            else if (!city)
                this._emptyText.text = _('Choose your city in the extension settings');
            else if (this._weather.loading)
                this._emptyText.text = _('Loading…');
            else
                this._emptyText.text = _('Could not load the weather');
            return;
        }

        const [iconName, summary] = describeCode(data.code, data.isDay);
        this._icon.icon_name = iconName;
        this._temperature.text = degrees(data.temperature);
        this._summary.text = summary;
        this._feels.text = _('Feels like %s').format(degrees(data.feels));
        this._humidity.text = _('Humidity %d%%  ·  Wind %s')
            .format(data.humidity, `${Math.round(data.wind)} ${data.windUnit}`);
        this._air.visible = data.aqi !== null;
        if (data.aqi !== null) {
            const [verdict, color] = describeAir(data.aqi);
            this._air.text = _('Air quality %d: %s').format(data.aqi, verdict);
            this._air.style = `color: ${color};`;
        }
        this._source.text = `${city.name}, ${clock(data.time)}  ·  Open-Meteo.com`;

        this._forecast.destroy_all_children();
        for (const hour of data.hours)
            this._addSlot(clock(hour.time), hour, hour.isDay, degrees(hour.temperature));
        this._forecast.add_child(new St.Widget({style_class: 'ayvon-divider', width: 1, height: 62, y_align: CENTER}));
        data.days.forEach((day, i) => this._addSlot(i === 0
            ? _('Tomorrow') : formatDate(new Date(`${day.date}T12:00`), '%a'),
            day, true, `${degrees(day.max)} ${degrees(day.min)}`));
    }

    _addSlot(title, {code, rain}, isDay, value) {
        const slot = column('ayvon-slot', {x_expand: true});
        slot.add_child(label(title, 'ayvon-slot-name', {x_align: CENTER}));
        slot.add_child(icon(describeCode(code, isDay)[0], 20, {x_align: CENTER}));
        slot.add_child(label(value, 'ayvon-slot-value', {x_align: CENTER}));
        slot.add_child(label(rain >= RAIN_FROM || code >= WET_CODE ? `${rain}%` : ' ', 'ayvon-slot-rain', {x_align: CENTER}));
        this._forecast.add_child(slot);
    }
});
