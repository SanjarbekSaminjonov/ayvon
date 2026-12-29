import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

const URI_LIST = 'text/uri-list';

/**
 * Catches files dragged from applications such as Files.
 *
 * The shell cannot be a drop target itself: all it knows is that a drag started and
 * where the pointer is. So the file list is read while the pointer is over the notch
 * and used once the button is released.
 */
export class DropWatcher {
    /**
     * @param {object} handlers - contains(x, y), enter(), leave(), drop(uris)
     */
    constructor(handlers) {
        this._handlers = handlers;
        this._selection = global.display.get_selection();
        this._pollId = 0;
        this._reset();
        this._ownerId = this._selection.connect('owner-changed', (_s, type, source) => {
            if (type !== Meta.SelectionType.SELECTION_DND)
                return;
            if (source && source.get_mimetypes().includes(URI_LIST))
                this._begin();
            else
                this._end();
        });
    }

    _reset() {
        this._inside = false;
        this._uris = null;
        this._dropPending = false;
        this._token = null;
    }

    _begin() {
        this._stopPolling();
        this._reset();
        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            const [x, y, modifiers] = global.get_pointer();
            if (!(modifiers & Clutter.ModifierType.BUTTON1_MASK)) {
                this._pollId = 0;
                this._end();
                return GLib.SOURCE_REMOVE;
            }
            const inside = this._handlers.contains(x, y);
            if (inside !== this._inside) {
                this._inside = inside;
                if (inside) {
                    this._handlers.enter();
                    this._readUris();
                } else {
                    this._handlers.leave();
                }
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _readUris() {
        if (this._token)
            return;
        const token = this._token = {};
        const stream = Gio.MemoryOutputStream.new_resizable();
        this._selection.transfer_async(Meta.SelectionType.SELECTION_DND, URI_LIST, -1, stream, null,
            (selection, res) => {
                try {
                    selection.transfer_finish(res);
                    stream.close(null);
                } catch (e) {
                    console.warn(`Ayvon: could not read the dragged files: ${e.message}`);
                    return;
                }
                if (this._token !== token)
                    return;
                const text = new TextDecoder().decode(stream.steal_as_bytes().toArray());
                this._uris = text.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
                // The button was released before the list arrived
                if (this._dropPending)
                    this._drop();
            });
    }

    _end() {
        this._stopPolling();
        if (!this._inside)
            return;
        this._inside = false;
        if (this._uris) {
            this._drop();
        } else {
            this._dropPending = true;
            this._handlers.leave();
        }
    }

    _drop() {
        const uris = this._uris;
        this._reset();
        this._handlers.drop(uris);
    }

    _stopPolling() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
    }

    destroy() {
        this._stopPolling();
        this._reset();
        this._selection.disconnect(this._ownerId);
    }
}
