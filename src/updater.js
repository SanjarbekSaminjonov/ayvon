import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

import {createSession, fetchBytes, fetchJson, fetchText} from './net.js';

// Plain downloads: api.github.com only takes 60 requests an hour from one address, which
// everybody in the same network shares
const RELEASES = 'https://github.com/SanjarbekSaminjonov/ayvon/releases';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIRST_LOOK = MINUTE; // after logging in or unlocking the screen
const BUSY_LOOK = MINUTE;

/** @returns {boolean} whether version a comes after b, for example 1.10.0 after 1.9.2 */
export function isNewer(a, b) {
    const [left, right] = [a, b].map(version => version.split('.').map(Number));
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const difference = (left[i] ?? 0) - (right[i] ?? 0);
        if (difference)
            return difference > 0;
    }
    return false;
}

async function run(...argv) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDERR_PIPE);
    const stderr = await new Promise((resolve, reject) => {
        process.communicate_utf8_async(null, null, (p, res) => {
            try {
                resolve(p.communicate_utf8_finish(res)[2]);
            } catch (e) {
                reject(e);
            }
        });
    });
    if (!process.get_successful())
        throw new Error(`${argv[0]}: ${stderr.trim()}`);
}

/**
 * Installs new releases from GitHub once a day, then restarts the extension.
 *
 * An archive is only installed if its checksum is the one published with it, and if the
 * release says that it works with this version of GNOME Shell.
 *
 * The settings window runs in another process. It asks for an update by writing
 * "requested:<time>" to the update-status key, and the answer is written there as well:
 * "checking", "latest", "installed:<version>", "unsupported:<version>" or "failed".
 */
export class Updater {
    constructor({extension, version, store, settings, isBusy}) {
        this._extension = extension;
        this._version = version;
        this._store = store;
        this._settings = settings;
        this._isBusy = isBusy;
        this._session = createSession();
        this._timeoutId = 0;
        settings.connectObject(
            'changed::auto-update', () => this._schedule(FIRST_LOOK),
            'changed::update-status', () => this._onRequest(), this);
        this._schedule(FIRST_LOOK);
    }

    _onRequest() {
        if (!this._settings.get_string('update-status').startsWith('requested:'))
            return;
        this._asked = true;
        this._settings.set_string('update-status', 'checking');
        this._look().catch(logError);
    }

    _schedule(seconds) {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        // What was installed by hand still has to be started
        if (!this._installed && !this._settings.get_boolean('auto-update'))
            return;
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => {
            this._timeoutId = 0;
            this._look().catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _look() {
        if (this._looking)
            return; // the answer will be written when it has finished
        this._looking = true;
        let next = HOUR, status;
        try {
            const age = Date.now() - this._store.data.checkedAt;
            if (!this._installed && (this._asked || age < 0 || age >= DAY * 1000)) {
                status = await this._update();
                if (this._destroyed)
                    return;
                this._store.data.checkedAt = Date.now();
                this._store.save();
            }
        } catch (e) {
            if (this._destroyed)
                return;
            status = 'failed';
            console.warn(`Ayvon: could not update: ${e.message}`);
        } finally {
            this._looking = false;
        }
        if (this._asked)
            this._settings.set_string('update-status', status ?? `installed:${this._installed}`);
        this._asked = false;

        if (this._installed) {
            if (!this._isBusy()) {
                this._extension.restart();
                return;
            }
            next = BUSY_LOOK;
        }
        this._schedule(next);
    }

    /** @returns {Promise<string>} the outcome, as written to the update-status key */
    async _update() {
        const metadata = await fetchJson(this._session, `${RELEASES}/latest/download/metadata.json`);
        const version = metadata['version-name'];
        if (!/^\d+(\.\d+)*$/.test(version))
            throw new Error('the latest release has no valid version');
        if (!isNewer(version, this._version))
            return 'latest';
        const [major] = PACKAGE_VERSION.split('.');
        if (!metadata['shell-version'].includes(major)) {
            console.log(`Ayvon: ${version} does not support GNOME Shell ${major}, not updating`);
            return `unsupported:${version}`;
        }

        // By version, in case another release comes out meanwhile
        const files = `${RELEASES}/download/v${version}`;
        const name = `${this._extension.uuid}.shell-extension.zip`;
        const sums = await fetchText(this._session, `${files}/SHA256SUMS`);
        const bytes = await fetchBytes(this._session, `${files}/${name}`);
        const checksum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        if (!sums.split('\n').includes(`${checksum}  ${name}`))
            throw new Error(`the archive of ${version} does not match its checksum`);
        if (this._destroyed)
            return 'failed';

        const dir = GLib.Dir.make_tmp('ayvon-XXXXXX');
        const archive = GLib.build_filenamev([dir, name]);
        try {
            GLib.file_set_contents(archive, bytes.get_data());
            await run('gnome-extensions', 'install', '--force', archive);
        } finally {
            GLib.unlink(archive);
            GLib.rmdir(dir);
        }
        console.log(`Ayvon: ${version} is installed`);
        this._installed = version;
        return `installed:${version}`;
    }

    destroy() {
        this._destroyed = true;
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        this._settings.disconnectObject(this);
        this._session.abort();
    }
}
