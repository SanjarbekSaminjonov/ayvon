import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClockMover} from './src/clock.js';
import {FocusTimer} from './src/focusTimer.js';
import {CoverCache, Media} from './src/mpris.js';
import {Notch} from './src/notch.js';
import {Shelf} from './src/shelf.js';
import {Store} from './src/store.js';
import {Weather} from './src/weather.js';

export default class AyvonExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._store = new Store();
        this._timer = new FocusTimer(this._store);
        this._shelf = new Shelf(this._store, `${this.path}/helpers/images2pdf.js`);
        this._media = new Media();
        this._covers = new CoverCache();
        this._weather = new Weather(this._store, this._settings);
        this._notch = new Notch({
            settings: this._settings,
            store: this._store,
            shelf: this._shelf,
            timer: this._timer,
            media: this._media,
            covers: this._covers,
            weather: this._weather,
        });
        this._clock = new ClockMover(this._settings);

        Main.wm.addKeybinding('toggle-notch', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._notch.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-notch');

        this._clock.destroy();
        this._notch.destroy();
        this._weather.destroy();
        this._covers.destroy();
        this._media.destroy();
        this._shelf.destroy();
        this._timer.destroy();
        this._store.destroy();
        this._clock = this._notch = this._weather = this._covers = null;
        this._media = this._shelf = this._timer = this._store = this._settings = null;
    }
}
