import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import GWeather from 'gi://GWeather?version=4.0';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const MAX_RESULTS = 8;

/** Cities of the GWeather database whose name contains the query. */
function findCities(query) {
    const text = query.trim().toLowerCase();
    const starting = [], containing = [];
    const visit = parent => {
        for (let child = parent.next_child(null); child; child = parent.next_child(child)) {
            if (child.get_level() !== GWeather.LocationLevel.CITY) {
                visit(child);
            } else if (child.has_coords()) {
                const names = [child.get_name(), child.get_english_name()].map(n => n.toLowerCase());
                if (names.some(n => n.startsWith(text)))
                    starting.push(child);
                else if (names.some(n => n.includes(text)))
                    containing.push(child);
            }
        }
    };
    if (text.length > 1)
        visit(GWeather.Location.get_world());
    return [...starting, ...containing].slice(0, MAX_RESULTS);
}

export default class AyvonPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const general = new Adw.PreferencesGroup({title: _('General')});
        general.add(this._switchRow(settings, 'move-clock', _('Move the clock to the left'),
            _('It returns to the centre when this or the extension is turned off')));
        general.add(this._switchRow(settings, 'open-on-hover', _('Open on hover'),
            _('Otherwise the notch opens with a click')));
        general.add(this._switchRow(settings, 'notch-notifications', _('Notifications from the notch'),
            _('Otherwise they appear next to it')));
        general.add(this._shortcutRow(settings, window, 'toggle-notch', _('Keyboard shortcut')));
        general.add(this._transparencyRow(settings));
        page.add(general);

        const clipboard = new Adw.PreferencesGroup({title: _('Clipboard')});
        clipboard.add(this._switchRow(settings, 'clipboard-history', _('Remember what is copied'),
            _('Only in memory, until you log out. What password managers mark as secret is left out.')));
        clipboard.add(this._shortcutRow(settings, window, 'toggle-clipboard', _('Keyboard shortcut')));
        page.add(clipboard);

        const weather = new Adw.PreferencesGroup({
            title: _('Weather'),
            description: _('The approximate location of the city is sent to Open-Meteo.com'),
        });
        weather.add(this._switchRow(settings, 'show-weather', _('Show the weather'), ''));
        weather.add(this._cityRow(settings, 'weather-city', _('City'), _('Same as in GNOME Weather')));
        weather.add(this._cityRow(settings, 'second-weather-city', _('Second city'), _('None')));
        weather.add(this._unitRow(settings));
        page.add(weather);

        const updates = new Adw.PreferencesGroup({title: _('Updates')});
        updates.add(this._switchRow(settings, 'auto-update', _('Update automatically'),
            _('Looks for a new version on GitHub once a day and installs it')));
        updates.add(this._updateRow(settings, window));
        page.add(updates);

        window.add(page);
    }

    _switchRow(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    /** The extension does the work, see src/updater.js for what is written to the key. */
    _updateRow(settings, window) {
        const row = new Adw.ActionRow();
        const showVersion = () => {
            // Not this.metadata: the shell keeps what it has read at login, also after an update
            const [, bytes] = GLib.file_get_contents(`${this.path}/metadata.json`);
            const metadata = JSON.parse(new TextDecoder().decode(bytes));
            row.title = _('Version %s').replace('%s', metadata['version-name']);
        };
        showVersion();
        const button = new Gtk.Button({label: _('Update now'), valign: Gtk.Align.CENTER});
        row.add_suffix(button);

        let timeoutId = 0;
        const stopWaiting = () => {
            if (timeoutId)
                GLib.source_remove(timeoutId);
            timeoutId = 0;
        };
        button.connect('clicked', () => {
            settings.set_string('update-status', `requested:${Date.now()}`);
            timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                timeoutId = 0;
                row.subtitle = _('Turn Ayvon on to update it');
                button.sensitive = true;
                return GLib.SOURCE_REMOVE;
            });
        });
        settings.connect('changed::update-status', () => {
            const [status, version] = settings.get_string('update-status').split(':');
            button.sensitive = !['requested', 'checking'].includes(status);
            if (status !== 'requested')
                stopWaiting();
            if (!['requested', 'checking'].includes(status))
                showVersion(); // it may also have been updated on its own
            row.subtitle = {
                requested: _('Looking for a new version…'),
                checking: _('Looking for a new version…'),
                latest: _('This is the latest version'),
                installed: _('Updated'),
                unsupported: _('Version %s does not support your GNOME Shell').replace('%s', version),
                failed: _('Could not update, check the internet connection'),
            }[status] ?? '';
        });
        window.connect('close-request', stopWaiting);
        return row;
    }

    _transparencyRow(settings) {
        const row = new Adw.ActionRow({
            title: _('Transparency'),
            subtitle: _('Available when the clock is on the left'),
        });
        const scale = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({upper: 50, step_increment: 1, page_increment: 5}),
            digits: 0,
            draw_value: true,
            value_pos: Gtk.PositionType.LEFT,
            width_request: 220,
            valign: Gtk.Align.CENTER,
        });
        scale.set_format_value_func((_scale, value) => `${value}%`);
        settings.bind('transparency', scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('move-clock', row, 'sensitive', Gio.SettingsBindFlags.GET);
        row.add_suffix(scale);
        return row;
    }

    _shortcutRow(settings, window, key, title) {
        const row = new Adw.ActionRow({title, activatable: true});
        const label = new Gtk.ShortcutLabel({valign: Gtk.Align.CENTER, disabled_text: _('Off')});
        const sync = () => (label.accelerator = settings.get_strv(key)[0] ?? '');
        settings.connect(`changed::${key}`, sync);
        sync();
        row.add_suffix(label);
        row.connect('activated', () => this._captureShortcut(settings, window, key));
        return row;
    }

    _captureShortcut(settings, window, name) {
        const dialog = new Adw.AlertDialog({
            heading: _('Press the new shortcut'),
            body: _('Backspace turns the shortcut off'),
        });
        dialog.add_response('cancel', _('Cancel'));
        const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        keys.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            const modifiers = state & Gtk.accelerator_get_default_mod_mask();
            const key = Gdk.keyval_to_lower(keyval);
            if (!modifiers && key === Gdk.KEY_Escape)
                return Gdk.EVENT_PROPAGATE;
            if (!modifiers && key === Gdk.KEY_BackSpace)
                settings.set_strv(name, []);
            else if (modifiers & ~Gdk.ModifierType.SHIFT_MASK && Gtk.accelerator_valid(key, modifiers))
                settings.set_strv(name, [Gtk.accelerator_name(key, modifiers)]);
            else
                return Gdk.EVENT_STOP;
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(keys);
        dialog.present(window);
    }

    _unitRow(settings) {
        const units = ['auto', 'celsius', 'fahrenheit'];
        const row = new Adw.ComboRow({
            title: _('Temperature unit'),
            model: Gtk.StringList.new([_('Automatic'), '°C', '°F']),
        });
        // Can also be changed on the weather page
        const sync = () => (row.selected = units.indexOf(settings.get_string('temperature-unit')));
        settings.connect('changed::temperature-unit', sync);
        sync();
        settings.bind('show-weather', row, 'sensitive', Gio.SettingsBindFlags.GET);
        row.connect('notify::selected', () => settings.set_string('temperature-unit', units[row.selected]));
        return row;
    }

    /** The same choice as on the weather page. */
    /** @param {string} none - what it means when no city is chosen */
    _cityRow(settings, key, title, none) {
        const row = new Adw.ExpanderRow({title});
        settings.bind('show-weather', row, 'sensitive', Gio.SettingsBindFlags.GET);
        const sync = () => {
            const [name] = settings.get_value(key).deepUnpack();
            row.subtitle = GLib.markup_escape_text(name || none, -1);
        };
        settings.connect(`changed::${key}`, sync);
        sync();

        const choose = (name, latitude, longitude) => {
            settings.set_value(key, new GLib.Variant('(sdd)', [name, latitude, longitude]));
            row.expanded = false;
        };
        const search = new Gtk.SearchEntry({
            placeholder_text: _('Search for a city'),
            margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12,
        });
        row.add_row(new Adw.PreferencesRow({child: search, activatable: false}));
        const same = new Adw.ActionRow({title: none, activatable: true});
        same.connect('activated', () => choose('', 0, 0));
        row.add_row(same);

        let results = [];
        search.connect('search-changed', () => {
            results.forEach(result => row.remove(result));
            results = findCities(search.text).map(city => {
                const result = new Adw.ActionRow({
                    title: GLib.markup_escape_text(city.get_name(), -1),
                    subtitle: GLib.markup_escape_text(city.get_country_name() ?? '', -1),
                    activatable: true,
                });
                result.connect('activated', () => choose(city.get_name(), ...city.get_coords()));
                row.add_row(result);
                return result;
            });
        });
        return row;
    }
}
