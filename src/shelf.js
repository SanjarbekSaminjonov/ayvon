import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

const PORTAL = 'org.freedesktop.portal.Desktop';

/** File shelf. Only remembers where the files are, never moves or changes them. */
export class Shelf extends Signals.EventEmitter {
    constructor(store, helperPath) {
        super();
        this._store = store;
        this._helper = helperPath;
        this._cancellable = new Gio.Cancellable();
        this._portalId = 0;
    }

    get uris() {
        return this._store.data.files;
    }

    /** @returns {number} how many files were new */
    add(uris) {
        const fresh = [...new Set(uris)].filter(u => u.startsWith('file://') && !this.uris.includes(u));
        if (fresh.length)
            this.replace([...this.uris, ...fresh]);
        return fresh.length;
    }

    remove(uris) {
        this.replace(this.uris.filter(u => !uris.includes(u)));
    }

    replace(uris) {
        this._store.data.files = uris;
        this._store.save();
        this.emit('changed');
    }

    /**
     * Joins images into a PDF and puts it on the shelf. Runs in a separate process,
     * because decoding large photos would freeze the shell.
     */
    async makePdf(uris) {
        const gjs = GLib.find_program_in_path('gjs');
        if (!gjs)
            throw new Error('gjs is not installed');
        const files = uris.map(u => Gio.File.new_for_uri(u));
        const out = this._freePdfPath(files[0]);
        const proc = Gio.Subprocess.new(
            [gjs, '-m', this._helper, out, ...files.map(f => f.get_path())],
            Gio.SubprocessFlags.STDERR_PIPE);
        const stderr = await new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, this._cancellable, (p, res) => {
                try {
                    resolve(p.communicate_utf8_finish(res)[2]);
                } catch (e) {
                    reject(e);
                }
            });
        });
        if (!proc.get_successful())
            throw new Error(stderr.trim().split('\n').at(-1) || 'gjs failed');
        const uri = Gio.File.new_for_path(out).get_uri();
        this.add([uri]);
        return uri;
    }

    _freePdfPath(first) {
        let dir = first.get_parent().get_path();
        if (GLib.access(dir, 2 /* W_OK */) !== 0)
            dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS) ?? GLib.get_home_dir();
        const base = first.get_basename().replace(/\.[^.]+$/, '');
        for (let n = 1; ; n++) {
            const path = GLib.build_filenamev([dir, n === 1 ? `${base}.pdf` : `${base} (${n}).pdf`]);
            if (!GLib.file_test(path, GLib.FileTest.EXISTS))
                return path;
        }
    }

    /** Opens the system file chooser. */
    async choose() {
        const bus = Gio.DBus.session;
        const token = `ayvon_${GLib.random_int()}`;
        const sender = bus.get_unique_name().slice(1).replaceAll('.', '_');
        const handle = `/org/freedesktop/portal/desktop/request/${sender}/${token}`;

        this._unsubscribePortal();
        this._portalId = bus.signal_subscribe(PORTAL, 'org.freedesktop.portal.Request', 'Response',
            handle, null, Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
                this._unsubscribePortal();
                const [code, results] = params.recursiveUnpack();
                if (code === 0 && this.add(results.uris ?? []))
                    this.emit('chosen');
            });
        await new Promise((resolve, reject) => {
            bus.call(PORTAL, '/org/freedesktop/portal/desktop',
                'org.freedesktop.portal.FileChooser', 'OpenFile',
                new GLib.Variant('(ssa{sv})', ['', _('Add files to the shelf'), {
                    handle_token: new GLib.Variant('s', token),
                    multiple: new GLib.Variant('b', true),
                }]),
                null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (b, res) => {
                    try {
                        resolve(b.call_finish(res));
                    } catch (e) {
                        this._unsubscribePortal();
                        reject(e);
                    }
                });
        });
    }

    _unsubscribePortal() {
        if (this._portalId)
            Gio.DBus.session.signal_unsubscribe(this._portalId);
        this._portalId = 0;
    }

    destroy() {
        this._cancellable.cancel();
        this._unsubscribePortal();
        this.disconnectAll();
    }
}
