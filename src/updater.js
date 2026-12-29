import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';

import {createSession, fetchBytes, fetchJson} from './net.js';

const LATEST = 'https://api.github.com/repos/SanjarbekSaminjonov/ayvon/releases/latest';
const DOWNLOADS = 'https://github.com/SanjarbekSaminjonov/ayvon/releases/download/';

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
 * An archive is only installed if its checksum is the one GitHub gives for it, and if
 * it says that it works with this version of GNOME Shell.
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
        // Turning the setting on is also the way to look for updates right away
        settings.connectObject('changed::auto-update', () => {
            store.data.checkedAt = 0;
            this._schedule(1);
        }, this);
        this._schedule(FIRST_LOOK);
    }

    _schedule(seconds) {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        if (!this._settings.get_boolean('auto-update'))
            return;
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, seconds, () => {
            this._timeoutId = 0;
            this._look().catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _look() {
        if (this._looking)
            return;
        this._looking = true;
        let next = HOUR;
        try {
            const age = Date.now() - this._store.data.checkedAt;
            if (this._installed || age < 0 || age >= DAY * 1000) {
                this._installed ||= await this._update();
                if (this._destroyed)
                    return;
                if (this._installed && !this._isBusy()) {
                    this._extension.restart();
                    return;
                }
                if (this._installed) {
                    next = BUSY_LOOK;
                } else {
                    this._store.data.checkedAt = Date.now();
                    this._store.save();
                }
            }
        } catch (e) {
            if (this._destroyed)
                return;
            console.warn(`Ayvon: could not update: ${e.message}`);
        } finally {
            this._looking = false;
        }
        this._schedule(next);
    }

    /** @returns {Promise<boolean>} whether a newer version was installed */
    async _update() {
        const release = await fetchJson(this._session, LATEST);
        const version = release.tag_name.replace(/^v/, '');
        if (!/^\d+(\.\d+)*$/.test(version) || !isNewer(version, this._version))
            return false;

        const asset = name => {
            const found = release.assets.find(file => file.name === name);
            if (!found?.browser_download_url.startsWith(DOWNLOADS))
                throw new Error(`release ${version} has no ${name}`);
            return found;
        };
        const metadata = await fetchJson(this._session, asset('metadata.json').browser_download_url);
        const [major] = PACKAGE_VERSION.split('.');
        if (!metadata['shell-version'].includes(major)) {
            console.log(`Ayvon: ${version} does not support GNOME Shell ${major}, not updating`);
            return false;
        }

        const {name, digest, browser_download_url: url} = asset(`${this._extension.uuid}.shell-extension.zip`);
        const bytes = await fetchBytes(this._session, url);
        const checksum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        if (digest !== `sha256:${checksum}`)
            throw new Error(`the archive of ${version} does not match its checksum`);
        if (this._destroyed)
            return false;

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
        return true;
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
