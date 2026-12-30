import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEFAULTS = {
    files: [], // URIs on the shelf
    timer: {duration: 25 * 60, remaining: 25 * 60, endsAt: 0},
    version: null, // that ran last
    checkedAt: 0, // when the last search for updates succeeded
    weather: null, // last forecast, so that unlocking the screen does not refetch it
    secondWeather: null, // the same for the second city
};

/** Keeps the state in ~/.local/share/ayvon/state.json. */
export class Store {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'ayvon']);
        this._path = GLib.build_filenamev([this._dir, 'state.json']);
        this._saveId = 0;
        this.data = clone(DEFAULTS);

        try {
            const [, bytes] = GLib.file_get_contents(this._path);
            const saved = JSON.parse(new TextDecoder().decode(bytes));
            for (const key in DEFAULTS) {
                if (saved[key] === undefined)
                    continue;
                this.data[key] = key === 'timer' ? {...DEFAULTS.timer, ...saved.timer} : saved[key];
            }
        } catch (e) {
            if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
                console.warn(`Ayvon: could not read the state: ${e.message}`);
        }
    }

    save() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, 400, () => {
            this._saveId = 0;
            this._write();
            return GLib.SOURCE_REMOVE;
        });
    }

    _write() {
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            GLib.file_set_contents(this._path, JSON.stringify(this.data, null, 2));
        } catch (e) {
            console.error(`Ayvon: could not save the state: ${e.message}`);
        }
    }

    destroy() {
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = 0;
        this._write();
    }
}

function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

/** Display name of a file on the shelf. */
export function fileName(uri) {
    return Gio.File.new_for_uri(uri).get_basename() ?? uri;
}
