import {bindtextdomain} from 'gettext';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

/**
 * Starts the version of Ayvon that is on the disk.
 *
 * The shell loads a file only once per login. Everything that changes between versions
 * is therefore kept in a folder named after the version, and an update takes effect
 * when the extension is turned off and on. This file itself may be from the version
 * that was installed at login: keep it small, and its interface to main.js the same.
 */
export default class AyvonExtension extends Extension {
    async enable() {
        const run = this._run = {};
        const [, bytes] = GLib.file_get_contents(`${this.path}/metadata.json`);
        const metadata = JSON.parse(new TextDecoder().decode(bytes));
        const version = metadata['version-name'];
        const {Ayvon} = await import(`${this.dir.get_uri()}/${version}/main.js`);
        // Turned off, or off and on again, in the meantime
        if (this._run !== run)
            return;
        bindtextdomain(metadata['gettext-domain'], `${this.path}/${version}/locale`);
        this._ayvon = new Ayvon(this, version);
    }

    disable() {
        this._run = null;
        this._ayvon?.destroy();
        this._ayvon = null;
    }

    /** Switches to the version that has just been installed. */
    restart() {
        this.disable();
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        const stylesheet = this.dir.get_child('stylesheet.css');
        theme.unload_stylesheet(stylesheet);
        theme.load_stylesheet(stylesheet);
        this.enable().catch(logError);
    }
}
