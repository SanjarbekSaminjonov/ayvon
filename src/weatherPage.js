import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {
    formatDateWithCFormatString as formatDate, formatTime as formatClock,
} from 'resource:///org/gnome/shell/misc/dateUtils.js';

import {CityPicker} from './cityPicker.js';
import {CENTER, column, icon, iconButton, label, pillButton, px, row, setStyleClass} from './ui.js';
import {describeAir, describeCode} from './weather.js';

const RAIN_FROM = 20; // percent; lower chances are hidden unless the code itself means rain
const WET_CODE = 51; // WMO codes from here on are precipitation

/** Local time of the city, in the user's 12 or 24 hour format. */
const clock = time => formatClock(new Date(time), {timeOnly: true});

/** Button of a city: opens its forecast, or lets another one be chosen when that is open. */
const CityChip = GObject.registerClass(
class AyvonCityChip extends St.Button {
    _init(onClick) {
        const box = row('ayvon-city-name');
        super._init({style_class: 'ayvon-city', child: box, can_focus: true});
        this._icon = icon('', 14);
        this._name = label('', 'ayvon-city-text');
        this._name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._value = label('', 'ayvon-city-value');
        this._arrow = icon('pan-down-symbolic', 13);
        for (const actor of [this._icon, this._name, this._value, this._arrow])
            box.add_child(actor);
        this.connect('clicked', onClick);
    }

    /** @param {string} value - temperature, for a city that is not open */
    setPlace({city, data, loading}, active, value) {
        this._name.text = city.name;
        this._icon.icon_name = active ? 'mark-location-symbolic'
            : data ? describeCode(data.code, data.isDay)[0]
                : loading ? 'content-loading-symbolic' : 'dialog-warning-symbolic';
        this._value.text = value;
        this._value.visible = !active && !!value;
        this._arrow.visible = active;
        this.accessible_name = active ? _('Change the city') : [city.name, value].filter(Boolean).join(' ');
    }
});

export const WeatherPage = GObject.registerClass(
class AyvonWeatherPage extends St.Widget {
    _init({weather, startTyping, stopTyping}) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._weather = weather;
        this._startTyping = startTyping;
        this._stopTyping = stopTyping;
        this._wanted = 0; // which of the cities to show

        this._empty = column('ayvon-empty', {x_align: CENTER, y_align: CENTER});
        this._empty.add_child(icon('weather-few-clouds-symbolic', 34, {x_align: CENTER, style_class: 'ayvon-accent'}));
        this._emptyText = label('', 'ayvon-title', {x_align: CENTER});
        this._empty.add_child(this._emptyText);
        this._chooseButton = pillButton(_('Choose a city'), () => this._openPicker(0));
        this._empty.add_child(this._chooseButton);
        this.add_child(this._empty);

        this._box = column('ayvon-page ayvon-weather', {x_expand: true, y_expand: true});
        const top = this._top = row('ayvon-weather-top', {x_expand: true});
        this._icon = icon('', 50, {style_class: 'ayvon-accent'});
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
        for (const actor of [this._icon, this._temperature, this._buildUnits(), text, details])
            top.add_child(actor);
        this._box.add_child(top);

        this._forecast = row('ayvon-forecast', {x_expand: true, y_expand: true, y_align: CENTER});
        this._box.add_child(this._forecast);

        const footer = row('ayvon-weather-footer', {x_align: CENTER});
        this._chips = weather.places.map((_place, i) => new CityChip(() => this._onChip(i)));
        this._addButton = iconButton('list-add-symbolic', 13, _('Add a second city'),
            () => this._openPicker(1), 'ayvon-city');
        for (const actor of [...this._chips, this._addButton])
            footer.add_child(actor);
        // Attribution is required by the Open-Meteo licence (CC BY 4.0)
        this._source = label('', 'ayvon-credit');
        footer.add_child(this._source);
        this._box.add_child(footer);
        this.add_child(this._box);

        const id = weather.connect('changed', () => this._sync());
        this.connect('destroy', () => weather.disconnect(id));
        this.connect('notify::mapped', () => {
            if (this.mapped) {
                this._wanted = 0; // the one in the collapsed notch
                weather.refreshAll();
                this._sync();
            } else if (this._picker && !this._closeId && !this._destroyed) {
                // Not from inside the signal: the actors are still being unmapped
                this._closeId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._closeId = 0;
                    this.goBack();
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        this.connect('destroy', () => {
            this._destroyed = true;
            if (this._closeId)
                GLib.source_remove(this._closeId);
        });
        this._sync();
    }

    _buildUnits() {
        const units = column('ayvon-units', {y_align: CENTER});
        this._unitButtons = [['°C', false], ['°F', true]].map(([name, fahrenheit]) => {
            const button = new St.Button({style_class: 'ayvon-unit', label: name, can_focus: true});
            button.connect('clicked', () => (this._weather.fahrenheit = fahrenheit));
            units.add_child(button);
            return [button, fahrenheit];
        });
        return units;
    }

    /** The city that is shown: the wanted one, unless only the other has data. */
    get _index() {
        const {places} = this._weather;
        return places[this._wanted].data || !places[1 - this._wanted].data ? this._wanted : 1 - this._wanted;
    }

    _onChip(index) {
        const {data, loading} = this._weather.places[index];
        if (index === this._index || !data && !loading) {
            this._openPicker(index);
            return;
        }
        this._wanted = index;
        this._sync();
        for (const actor of [this._top, this._forecast]) {
            actor.opacity = 0;
            actor.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _openPicker(index) {
        if (this._picker)
            return;
        const none = index ? _('Show only one city') : _('Same as in GNOME Weather');
        this._picker = new CityPicker({
            none: this._weather.hasOwnCity(index) ? none : null,
            choose: city => {
                this._wanted = city ? index : 0;
                this.goBack();
                this._weather.setCity(index, city);
            },
            cancel: () => this.goBack(),
        });
        this.add_child(this._picker);
        this._sync();
        this._startTyping(this._picker.entry);
    }

    /** @returns {boolean} false when there is nothing to go back from */
    goBack() {
        if (!this._picker)
            return false;
        this._picker.destroy();
        this._picker = null;
        this._sync();
        this._stopTyping();
        return true;
    }

    _sync() {
        const {places, enabled, fahrenheit} = this._weather;
        const index = this._index;
        const {data, city, loading} = places[index];
        this._empty.visible = !data && !this._picker;
        this._box.visible = !!data && !this._picker;
        if (!data) {
            // Also when loading fails, or a wrong city could never be changed
            this._chooseButton.visible = enabled && !(city && loading);
            this._chooseButton.label = city ? _('Change the city') : _('Choose a city');
            if (!enabled)
                this._emptyText.text = _('Weather is turned off in the settings');
            else if (!city)
                this._emptyText.text = _('Which city should the weather be for?');
            else if (loading)
                this._emptyText.text = _('Loading…');
            else
                this._emptyText.text = _('Could not load the weather');
            return;
        }

        const degrees = value => this._weather.formatTemperature(value);
        const [iconName, summary] = describeCode(data.code, data.isDay);
        this._icon.icon_name = iconName;
        this._temperature.text = degrees(data.temperature);
        for (const [button, isFahrenheit] of this._unitButtons)
            setStyleClass(button, 'ayvon-unit-active', isFahrenheit === fahrenheit);
        this._summary.text = summary;
        this._feels.text = _('Feels like %s').format(degrees(data.feels));
        this._humidity.text = _('Humidity %d%%  ·  Wind %s')
            .format(data.humidity, this._weather.formatWind(data.wind));
        this._air.visible = data.aqi !== null;
        if (data.aqi !== null) {
            const [verdict, color] = describeAir(data.aqi);
            this._air.text = _('Air quality %d: %s').format(data.aqi, verdict);
            this._air.style = `color: ${color};`;
        }
        this._chips.forEach((chip, i) => {
            const place = places[i];
            chip.visible = !!place.city;
            if (!place.city)
                return;
            chip.setPlace(place, i === index, place.data ? degrees(place.data.temperature) : '');
            setStyleClass(chip, 'ayvon-city-active', i === index && !!places[1 - i].city);
        });
        this._addButton.visible = !places[1].city;
        this._source.text = `${clock(data.time)}  ·  Open-Meteo.com`;

        this._forecast.destroy_all_children();
        for (const hour of data.hours)
            this._addSlot(clock(hour.time), hour, hour.isDay, degrees(hour.temperature));
        this._forecast.add_child(new St.Widget({style_class: 'ayvon-divider', width: px(1), height: px(62), y_align: CENTER}));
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
