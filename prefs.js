import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class AyvonPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const general = new Adw.PreferencesGroup({title: _('General')});
        general.add(this._switchRow(settings, 'move-clock', _('Move the clock to the left'),
            _('It returns to the centre when this or the extension is turned off')));
        general.add(this._switchRow(settings, 'open-on-hover', _('Open on hover'),
            _('Otherwise the notch opens with a click')));
        general.add(this._shortcutRow(settings, window));
        general.add(this._transparencyRow(settings));
        page.add(general);

        const weather = new Adw.PreferencesGroup({
            title: _('Weather'),
            description: _('The approximate location of the city is sent to Open-Meteo.com'),
        });
        weather.add(this._switchRow(settings, 'show-weather', _('Show the weather'), ''));
        weather.add(this._cityRow(settings));
        weather.add(this._unitRow(settings));
        page.add(weather);

        const updates = new Adw.PreferencesGroup({title: _('Updates')});
        updates.add(this._switchRow(settings, 'auto-update', _('Update automatically'),
            _('Looks for a new version on GitHub once a day and installs it')));
        page.add(updates);

        window.add(page);
    }

    _switchRow(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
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

    _shortcutRow(settings, window) {
        const row = new Adw.ActionRow({title: _('Keyboard shortcut'), activatable: true});
        const label = new Gtk.ShortcutLabel({valign: Gtk.Align.CENTER, disabled_text: _('Off')});
        const sync = () => (label.accelerator = settings.get_strv('toggle-notch')[0] ?? '');
        settings.connect('changed::toggle-notch', sync);
        sync();
        row.add_suffix(label);
        row.connect('activated', () => this._captureShortcut(settings, window));
        return row;
    }

    _captureShortcut(settings, window) {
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
                settings.set_strv('toggle-notch', []);
            else if (modifiers & ~Gdk.ModifierType.SHIFT_MASK && Gtk.accelerator_valid(key, modifiers))
                settings.set_strv('toggle-notch', [Gtk.accelerator_name(key, modifiers)]);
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

    _cityRow(settings) {
        const row = new Adw.ActionRow({
            title: _('City'),
            subtitle: _('Click its name on the weather page to change it'),
        });
        const name = new Gtk.Label({css_classes: ['dim-label']});
        const sync = () => {
            const [chosen] = settings.get_value('weather-city').deepUnpack();
            name.label = chosen || _('Same as in GNOME Weather');
        };
        settings.connect('changed::weather-city', sync);
        sync();
        row.add_suffix(name);
        settings.bind('show-weather', row, 'sensitive', Gio.SettingsBindFlags.GET);
        return row;
    }
}
