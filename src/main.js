import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClockMover} from './clock.js';
import {FocusTimer} from './focusTimer.js';
import {CoverCache, Media} from './mpris.js';
import {Notch} from './notch.js';
import {Shelf} from './shelf.js';
import {Store} from './store.js';
import {Updater} from './updater.js';
import {Weather} from './weather.js';

/** Everything the extension does while it is turned on. */
export class Ayvon {
    /**
     * @param {Extension} extension
     * @param {string} version - the version this code belongs to
     */
    constructor(extension, version) {
        this._settings = extension.getSettings();
        this._store = new Store();
        this._timer = new FocusTimer(this._store);
        this._shelf = new Shelf(this._store, `${extension.path}/helpers/images2pdf.js`);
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
            openSettings: () => extension.openPreferences(),
        });
        this._clock = new ClockMover(this._settings);

        Main.wm.addKeybinding('toggle-notch', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._notch.toggle());

        this._updater = new Updater({
            extension, version,
            store: this._store,
            settings: this._settings,
            isBusy: () => this._notch.isOpen,
        });
        const previous = this._store.data.version;
        this._store.data.version = version;
        if (previous && previous !== version)
            this._notch.peek('emblem-ok-symbolic', _('Ayvon was updated to %s').format(version));
    }

    destroy() {
        Main.wm.removeKeybinding('toggle-notch');

        this._updater.destroy();
        this._clock.destroy();
        this._notch.destroy();
        this._weather.destroy();
        this._covers.destroy();
        this._media.destroy();
        this._shelf.destroy();
        this._timer.destroy();
        this._store.destroy();
    }
}
