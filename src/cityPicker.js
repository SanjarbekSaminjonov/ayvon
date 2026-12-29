import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {findCities} from './cities.js';
import {createSession} from './net.js';
import {CENTER, column, icon, iconButton, label, makeVertical, row} from './ui.js';

const TYPING_PAUSE = 300; // ms to wait for the next letter before searching

/** Search field with the cities found below it. */
export const CityPicker = GObject.registerClass(
class AyvonCityPicker extends St.BoxLayout {
    /**
     * @param {object} params
     * @param {boolean} params.canReset - offer the city of GNOME Weather
     * @param {Function} params.choose - gets the chosen city, or null for the one of GNOME Weather
     * @param {Function} params.cancel
     */
    _init({canReset, choose, cancel}) {
        super._init({style_class: 'ayvon-page', x_expand: true, y_expand: true});
        makeVertical(this);
        this._choose = choose;
        this._canReset = canReset;
        this._session = createSession();
        this._searchId = 0;

        const top = row('ayvon-actions', {x_expand: true});
        top.add_child(iconButton('go-previous-symbolic', 16, _('Back'), cancel));
        this.entry = new St.Entry({
            style_class: 'ayvon-entry', hint_text: _('Search for a city'), can_focus: true,
            x_expand: true, y_align: CENTER,
        });
        this.entry.set_primary_icon(icon('edit-find-symbolic', 15, {style_class: 'ayvon-dim'}));
        this.entry.clutter_text.connect('text-changed', () => this._onTyped());
        this.entry.clutter_text.connect('activate', () => this._onActivated());
        top.add_child(this.entry);
        this.add_child(top);

        this._results = column('ayvon-results', {x_expand: true, y_expand: true});
        this.add_child(this._results);
        this._showResults([]);

        this.connect('destroy', () => {
            this._destroyed = true;
            this._cancelSearch();
            this._session.abort();
        });
    }

    _cancelSearch() {
        if (this._searchId)
            GLib.source_remove(this._searchId);
        this._searchId = 0;
    }

    _onTyped() {
        this._cancelSearch();
        this._cities = null;
        this._chooseFirst = false;
        this._searchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TYPING_PAUSE, () => {
            this._searchId = 0;
            this._search(this.entry.text).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Enter picks the first city, also when the answer has not come yet. */
    _onActivated() {
        if (this._cities?.length)
            this._choose(this._cities[0]);
        else
            this._chooseFirst = true;
    }

    async _search(text) {
        let cities = [], message = '';
        try {
            cities = await findCities(this._session, text);
            if (!cities.length && text.trim().length > 1)
                message = _('No such city was found');
        } catch (e) {
            message = _('Could not search, check the connection');
            if (!this._destroyed)
                console.warn(`Ayvon: city search failed: ${e.message}`);
        }
        // An answer to what was typed before
        if (this._destroyed || text !== this.entry.text)
            return;
        this._cities = cities;
        if (this._chooseFirst && cities.length) {
            this._choose(cities[0]);
            return;
        }
        this._showResults(cities, message);
    }

    _showResults(cities, message) {
        this._results.destroy_all_children();
        for (const city of cities)
            this._results.add_child(this._result(city.name, city.region, () => this._choose(city)));
        if (message)
            this._results.add_child(label(message, 'ayvon-dim', {x_expand: true, y_expand: true, x_align: CENTER}));
        else if (!cities.length && !this.entry.text && this._canReset)
            this._results.add_child(this._result(_('Same as in GNOME Weather'), '', () => this._choose(null)));
    }

    _result(name, region, onClick) {
        const line = row('ayvon-result-line', {x_expand: true});
        line.add_child(label(name, 'ayvon-result-name'));
        const place = label(region, 'ayvon-result-region', {x_expand: true, x_align: Clutter.ActorAlign.START});
        place.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        line.add_child(place);
        const button = new St.Button({
            style_class: 'ayvon-result', child: line, can_focus: true, x_expand: true,
            accessible_name: [name, region].filter(Boolean).join(', '),
        });
        button.connect('clicked', onClick);
        return button;
    }
});
