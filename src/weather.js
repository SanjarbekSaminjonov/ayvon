import Gio from 'gi://Gio';
import GWeather from 'gi://GWeather?version=4.0';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {createSession, fetchJson} from './net.js';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const AIR = 'https://air-quality-api.open-meteo.com/v1/air-quality';

const MINUTE = 60e3;
const REFRESH = 15 * MINUTE; // Open-Meteo updates the current conditions this often
const RETRY = [0.5, 1, 2, 5, 10]; // minutes to wait after consecutive failures
const STALE = 3 * 60 * MINUTE;

const WIND_UNITS = {ms: 'm/s', kmh: 'km/h', mph: 'mph', kn: 'kn'};

/** WMO code -> [icon, description] */
export function describeCode(code, isDay = true) {
    const night = isDay ? '' : '-night';
    const table = {
        0: [`clear${night}`, _('Clear')],
        1: [`few-clouds${night}`, _('Mostly clear')],
        2: [`few-clouds${night}`, _('Partly cloudy')],
        3: ['overcast', _('Overcast')],
        45: ['fog', _('Fog')],
        48: ['fog', _('Freezing fog')],
        51: ['showers-scattered', _('Drizzle')],
        53: ['showers-scattered', _('Drizzle')],
        55: ['showers-scattered', _('Drizzle')],
        56: ['showers-scattered', _('Freezing rain')],
        57: ['showers-scattered', _('Freezing rain')],
        61: ['showers-scattered', _('Light rain')],
        63: ['showers', _('Rain')],
        65: ['showers', _('Heavy rain')],
        66: ['showers', _('Freezing rain')],
        67: ['showers', _('Freezing rain')],
        71: ['snow', _('Light snow')],
        73: ['snow', _('Snow')],
        75: ['snow', _('Heavy snow')],
        77: ['snow', _('Snow grains')],
        80: ['showers-scattered', _('Showers')],
        81: ['showers', _('Showers')],
        82: ['showers', _('Heavy showers')],
        85: ['snow', _('Snow')],
        86: ['snow', _('Heavy snow')],
        95: ['storm', _('Thunderstorm')],
        96: ['storm', _('Thunderstorm with hail')],
        97: ['storm', _('Heavy thunderstorm')],
        99: ['storm', _('Thunderstorm with hail')],
    };
    const [name, text] = table[code] ?? ['overcast', ''];
    return [`weather-${name}-symbolic`, text];
}

/** US AQI -> [verdict, colour] */
export function describeAir(aqi) {
    if (aqi <= 50)
        return [_('good'), '#7fe08a'];
    if (aqi <= 100)
        return [_('moderate'), '#f4d35e'];
    if (aqi <= 150)
        return [_('poor'), '#ffab5e'];
    if (aqi <= 200)
        return [_('unhealthy'), '#ff7a5c'];
    if (aqi <= 300)
        return [_('very unhealthy'), '#d58bff'];
    return [_('hazardous'), '#ff5c7a'];
}

export function degrees(value) {
    return `${Math.round(value)}°`.replace('-', '−');
}

/**
 * Forecast from Open-Meteo for the city chosen in the preferences, or else for the
 * first city of GNOME Weather.
 *
 * Has no timer of its own: whatever is on screen calls refresh(), which only sends
 * a request when the data is old enough. This also covers waking up from sleep.
 */
export class Weather extends Signals.EventEmitter {
    constructor(store, settings) {
        super();
        this._store = store;
        this._settings = settings;
        this._session = createSession();
        this._shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell.weather'});
        this._units = new Gio.Settings({schema_id: 'org.gnome.GWeather4'});
        const update = () => {
            this._readCity();
            this.emit('changed');
            this.refresh();
        };
        this._settings.connectObject('changed::show-weather', update, 'changed::weather-city', update,
            'changed::temperature-unit', update, this);
        this._shellSettings.connectObject('changed::locations', update, this);
        this._units.connectObject('changed', update, this);
        this._readCity();
    }

    get enabled() {
        return this._settings.get_boolean('show-weather');
    }

    /** @returns {?Array} [name, latitude, longitude] */
    _chosenCity() {
        const own = this._settings.get_value('weather-city').deepUnpack();
        if (own[0])
            return own;
        const [saved] = this._shellSettings.get_value('locations').deepUnpack();
        const location = saved && GWeather.Location.get_world().deserialize(saved);
        return location?.has_coords() ? [location.get_name(), ...location.get_coords()] : null;
    }

    _readCity() {
        this.city = null;
        this._nextAt = 0;
        this._failures = 0;
        try {
            const chosen = this.enabled ? this._chosenCity() : null;
            if (chosen) {
                // About 1 km: enough for a forecast without sending an exact place
                const [latitude, longitude] = chosen.slice(1).map(c => c.toFixed(2));
                const [temperature, speed] = this._chosenUnits();
                this.city = {name: chosen[0], latitude, longitude, temperature, speed};
            }
        } catch (e) {
            console.warn(`Ayvon: could not read the city: ${e.message}`);
        }
        const {weather} = this._store.data;
        if (weather && weather.key === this._key)
            this._nextAt = weather.fetchedAt + REFRESH;
    }

    get _key() {
        if (!this.city)
            return null;
        const {latitude, longitude, temperature, speed} = this.city;
        return [latitude, longitude, temperature, speed].join();
    }

    /** Latest forecast, null when missing or too old. */
    get data() {
        const {weather} = this._store.data;
        return weather && weather.key === this._key && Date.now() - weather.fetchedAt < STALE
            ? weather : null;
    }

    /** @returns {string[]} Open-Meteo names of the temperature and wind speed units */
    _chosenUnits() {
        const {TemperatureUnit, SpeedUnit} = GWeather;
        let temperature = this._settings.get_string('temperature-unit');
        if (temperature === 'auto') {
            const unit = TemperatureUnit.to_real(this._units.get_enum('temperature-unit'));
            temperature = unit === TemperatureUnit.FAHRENHEIT ? 'fahrenheit' : 'celsius';
        }
        const speed = {
            [SpeedUnit.MS]: 'ms',
            [SpeedUnit.KPH]: 'kmh',
            [SpeedUnit.MPH]: 'mph',
            [SpeedUnit.KNOTS]: 'kn',
        }[this._units.get_enum('speed-unit')] ?? (temperature === 'fahrenheit' ? 'mph' : 'kmh');
        return [temperature, speed];
    }

    get loading() {
        return !!this._loading;
    }

    refresh() {
        if (this.city && !this._loading && Date.now() >= this._nextAt)
            this._load().catch(logError);
    }

    async _load() {
        const key = this._key;
        const {latitude, longitude, temperature, speed} = this.city;
        const place = `latitude=${latitude}&longitude=${longitude}&timezone=auto`;
        this._loading = true;
        const [forecast, air] = await Promise.allSettled([
            fetchJson(this._session, `${FORECAST}?${place}&temperature_unit=${temperature}&wind_speed_unit=${speed}` +
                '&forecast_days=4&forecast_hours=6' +
                '&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m' +
                '&hourly=temperature_2m,weather_code,precipitation_probability,is_day' +
                '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'),
            fetchJson(this._session, `${AIR}?${place}&current=us_aqi`),
        ]);
        this._loading = false;
        if (this._destroyed)
            return;
        if (key !== this._key) {
            this.refresh();
            return;
        }
        try {
            if (forecast.status === 'rejected')
                throw forecast.reason;
            this._store.data.weather = {
                ...parse(forecast.value),
                windUnit: WIND_UNITS[speed],
                aqi: air.value?.current?.us_aqi ?? null,
                key,
                fetchedAt: Date.now(),
            };
            this._store.save();
            this._failures = 0;
            this._nextAt = Date.now() + REFRESH;
        } catch (e) {
            const minutes = RETRY[Math.min(this._failures++, RETRY.length - 1)];
            this._nextAt = Date.now() + minutes * MINUTE;
            console.warn(`Ayvon: no weather (${e.message}), next attempt in ${minutes} min`);
        }
        this.emit('changed');
    }

    destroy() {
        this._destroyed = true;
        this._settings.disconnectObject(this);
        this._shellSettings.disconnectObject(this);
        this._units.disconnectObject(this);
        this._session.abort();
        this.disconnectAll();
    }
}

function parse({current, hourly, daily}) {
    return {
        time: current.time,
        temperature: current.temperature_2m,
        feels: current.apparent_temperature,
        humidity: current.relative_humidity_2m,
        wind: current.wind_speed_10m,
        code: current.weather_code,
        isDay: !!current.is_day,
        // The first hour is the current one
        hours: hourly.time.slice(1).map((time, i) => ({
            time,
            temperature: hourly.temperature_2m[i + 1],
            code: hourly.weather_code[i + 1],
            isDay: !!hourly.is_day[i + 1],
            rain: hourly.precipitation_probability[i + 1] ?? 0,
        })),
        days: daily.time.slice(1).map((date, i) => ({
            date,
            code: daily.weather_code[i + 1],
            max: daily.temperature_2m_max[i + 1],
            min: daily.temperature_2m_min[i + 1],
            rain: daily.precipitation_probability_max[i + 1] ?? 0,
        })),
    };
}
