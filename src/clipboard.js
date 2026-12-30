import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

const MAX_ITEMS = 40;
const MAX_IMAGES = 10;
const MAX_TEXT = 200000; // characters
const MAX_IMAGE = 10 * 2 ** 20; // bytes
// Password managers add this type to what must not be remembered
const SECRET = 'x-kde-passwordManagerHint';
const TEXT_TYPES = ['UTF8_STRING', 'STRING', 'TEXT'];
const CLIPBOARD = St.ClipboardType.CLIPBOARD;

const LINK = /^(https?:\/\/|www\.)\S+$/i;
const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// Never written to disk. It is kept here because locking the screen turns extensions off.
let kept = [];

function describeText(text) {
    const trimmed = text.trim();
    const kind = LINK.test(trimmed) ? 'link' : COLOR.test(trimmed) ? 'color' : 'text';
    return {kind, text, key: `text:${text}`};
}

/** What has been copied lately, the newest first. */
export class ClipboardHistory extends Signals.EventEmitter {
    constructor(settings) {
        super();
        this._settings = settings;
        this._selection = global.display.get_selection();
        this._ownerId = 0;
        this._copies = 0;
        settings.connectObject('changed::clipboard-history', () => this._sync(), this);
        this._sync();
    }

    /** @returns {Array} {kind, key, time} with text, uris, or bytes, type and icon */
    get items() {
        return kept;
    }

    get enabled() {
        return this._settings.get_boolean('clipboard-history');
    }

    set enabled(value) {
        this._settings.set_boolean('clipboard-history', value);
    }

    _sync() {
        if (this.enabled && !this._ownerId) {
            this._ownerId = this._selection.connect('owner-changed', (_selection, type) => {
                if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                    this._onCopied();
            });
        } else if (!this.enabled) {
            this._stop();
            kept = [];
        }
        this.emit('changed');
    }

    _stop() {
        if (this._ownerId)
            this._selection.disconnect(this._ownerId);
        this._ownerId = 0;
        this._copies++; // answers that are still to come are ignored
    }

    _onCopied() {
        const copy = ++this._copies;
        const add = item => {
            if (copy === this._copies)
                this._add(item);
        };
        const types = this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
        if (types.includes(SECRET))
            return;

        const clipboard = St.Clipboard.get_default();
        const readText = () => clipboard.get_text(CLIPBOARD, (_clipboard, text) => {
            if (text?.trim() && text.length <= MAX_TEXT)
                add(describeText(text));
        });
        const image = types.includes('image/png') ? 'image/png' : types.find(type => type.startsWith('image/'));
        if (types.includes('text/uri-list')) {
            clipboard.get_content(CLIPBOARD, 'text/uri-list', (_clipboard, bytes) => {
                const uris = bytes ? new TextDecoder().decode(bytes.get_data()).split(/\r?\n/)
                    .filter(line => line && !line.startsWith('#')) : [];
                if (uris.length && uris.every(uri => uri.startsWith('file://')))
                    add({kind: 'files', uris, key: `files:${uris.join('\n')}`});
                else
                    readText();
            });
        } else if (types.some(type => type.startsWith('text/plain') || TEXT_TYPES.includes(type))) {
            readText();
        } else if (image) {
            clipboard.get_content(CLIPBOARD, image, (_clipboard, bytes) => {
                if (!bytes?.get_size() || bytes.get_size() > MAX_IMAGE)
                    return;
                const checksum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, bytes);
                add({kind: 'image', type: image, bytes, icon: Gio.BytesIcon.new(bytes), key: `image:${checksum}`});
            });
        }
    }

    _add(item) {
        let images = 0;
        kept = [{...item, time: Date.now()}, ...kept.filter(({key}) => key !== item.key)]
            .filter(({kind}) => kind !== 'image' || ++images <= MAX_IMAGES)
            .slice(0, MAX_ITEMS);
        this.emit('changed');
    }

    /** Puts an item on the clipboard again, which also makes it the newest. */
    copy({kind, text, uris, type, bytes}) {
        const clipboard = St.Clipboard.get_default();
        if (kind === 'image')
            clipboard.set_content(CLIPBOARD, type, bytes);
        else if (kind === 'files')
            clipboard.set_content(CLIPBOARD, 'text/uri-list', new TextEncoder().encode(`${uris.join('\r\n')}\r\n`));
        else
            clipboard.set_text(CLIPBOARD, text);
    }

    remove(item) {
        kept = kept.filter(({key}) => key !== item.key);
        this.emit('changed');
    }

    clear() {
        kept = [];
        this.emit('changed');
    }

    destroy() {
        this._stop();
        this._settings.disconnectObject(this);
        if (!Main.sessionMode.isLocked)
            kept = [];
        this.disconnectAll();
    }
}
