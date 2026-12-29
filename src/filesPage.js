import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {fileName} from './store.js';
import {ACCENT, CENTER, column, icon, iconButton, label, pillButton, row, setEnabled} from './ui.js';

const THUMB = 58;

const FileTile = GObject.registerClass(
class AyvonFileTile extends St.Button {
    _init(uri) {
        super._init({style_class: 'ayvon-tile', toggle_mode: true, can_focus: true});
        this.uri = uri;
        this.isImage = false;
        this._file = Gio.File.new_for_uri(uri);

        const box = column('ayvon-tile-box', {x_align: CENTER});
        this._preview = new St.Bin({width: 88, height: THUMB, x_align: CENTER, y_align: CENTER});
        this._preview.child = icon('text-x-generic-symbolic', 32);
        box.add_child(this._preview);
        const name = label(fileName(uri), 'ayvon-tile-name', {x_align: CENTER});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        box.add_child(name);
        this.child = box;
        this.accessible_name = fileName(uri);

        this._cancellable = new Gio.Cancellable();
        this.connect('destroy', () => this._cancellable.cancel());
        this._file.query_info_async('standard::content-type,standard::icon',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable, (file, res) => {
                try {
                    this._setInfo(file.query_info_finish(res));
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    // Moved or deleted
                    this.opacity = 110;
                    this._preview.child.icon_name = 'dialog-warning-symbolic';
                }
                this.notify('checked');
            });
    }

    _setInfo(info) {
        this.isImage = info.get_content_type()?.startsWith('image/') ?? false;
        if (this.isImage) {
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            this._preview.child = St.TextureCache.get_default().load_file_async(
                this._file, 88, THUMB, scaleFactor, this.get_resource_scale());
        } else {
            this._preview.child = new St.Icon({gicon: info.get_icon(), icon_size: 48});
        }
    }
});

export const FilesPage = GObject.registerClass(
class AyvonFilesPage extends St.Widget {
    _init({shelf, peek, close, reopen}) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._shelf = shelf;
        this._peek = peek;

        const choose = () => {
            close();
            shelf.choose().catch(e => peek('dialog-warning-symbolic',
                _('Could not open the file chooser: %s').format(e.message)));
        };

        this._empty = column('ayvon-drop', {x_expand: true, y_expand: true});
        const inner = column('ayvon-empty', {x_align: CENTER, y_align: CENTER, x_expand: true, y_expand: true});
        inner.add_child(icon('folder-download-symbolic', 34, {x_align: CENTER, style: `color: ${ACCENT};`}));
        this._hint = label('', 'ayvon-title', {x_align: CENTER});
        inner.add_child(this._hint);
        this._chooseButton = new St.Button({
            style_class: 'ayvon-ghost', label: _('Choose files'), can_focus: true, x_align: CENTER,
        });
        this._chooseButton.connect('clicked', choose);
        inner.add_child(this._chooseButton);
        this._empty.add_child(inner);
        this.add_child(this._empty);

        this._box = column('ayvon-page ayvon-files', {x_expand: true, y_expand: true});
        this._tiles = row('ayvon-tiles', {x_align: CENTER, x_expand: true});
        this._scroll = new St.ScrollView({
            x_expand: true,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            child: this._tiles,
        });
        // Let a plain mouse wheel scroll sideways too
        this._scroll.connect('scroll-event', (_a, event) => {
            const adjustment = this._scroll.hadjustment;
            const step = {
                [Clutter.ScrollDirection.UP]: -60,
                [Clutter.ScrollDirection.DOWN]: 60,
            }[event.get_scroll_direction()];
            if (!step)
                return Clutter.EVENT_PROPAGATE;
            adjustment.value += step;
            return Clutter.EVENT_STOP;
        });
        this._box.add_child(this._scroll);

        const actions = row('ayvon-actions', {x_align: CENTER, y_expand: true, y_align: CENTER});
        this._pdf = pillButton(_('Make PDF'), () => this._makePdf());
        this._open = iconButton('document-open-symbolic', 16, _('Open'), () => {
            for (const tile of this._selected())
                Gio.AppInfo.launch_default_for_uri_async(tile.uri, global.create_app_launch_context(0, -1), null, null);
            close();
        }, 'ayvon-round');
        this._copy = iconButton('edit-copy-symbolic', 16, _('Copy'), () => {
            const uris = this._selected().map(t => t.uri);
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
                new TextEncoder().encode(`${uris.join('\r\n')}\r\n`));
            peek('edit-copy-symbolic',
                ngettext('%d file copied', '%d files copied', uris.length).format(uris.length));
        }, 'ayvon-round');
        this._remove = iconButton('user-trash-symbolic', 16, _('Remove from the shelf'),
            () => shelf.remove(this._selected().map(t => t.uri)), 'ayvon-round');
        const add = iconButton('list-add-symbolic', 16, _('Add files'), choose, 'ayvon-round');
        for (const button of [this._pdf, this._open, this._copy, this._remove, add])
            actions.add_child(button);
        this._box.add_child(actions);
        this.add_child(this._box);

        this._shelfIds = [
            shelf.connect('changed', () => this._sync()),
            shelf.connect('chosen', () => reopen()),
        ];
        this.connect('destroy', () => this._shelfIds.forEach(id => shelf.disconnect(id)));
        this.setDropHint(false);
        this._sync();
    }

    setDropHint(active) {
        this._hint.text = active ? _('Release to put them on the shelf') : _('Drop files here');
        this._chooseButton.visible = !active;
        for (const actor of [this._empty, this._scroll]) {
            if (active)
                actor.add_style_class_name('ayvon-drop-active');
            else
                actor.remove_style_class_name('ayvon-drop-active');
        }
    }

    /** Selected tiles, or all of them when nothing is selected. */
    _selected() {
        const tiles = this._tiles.get_children();
        const checked = tiles.filter(t => t.checked);
        return checked.length ? checked : tiles;
    }

    _sync() {
        const {uris} = this._shelf;
        const tiles = new Map(this._tiles.get_children().map(t => [t.uri, t]));
        for (const [uri, tile] of tiles) {
            if (!uris.includes(uri))
                tile.destroy();
        }
        for (const uri of uris) {
            if (tiles.has(uri))
                continue;
            const tile = new FileTile(uri);
            tile.connect('notify::checked', () => this._syncActions());
            this._tiles.add_child(tile);
        }
        this._empty.visible = uris.length === 0;
        this._box.visible = uris.length > 0;
        this._syncActions();
    }

    _syncActions() {
        setEnabled(this._pdf, !this._busy && this._selected().some(t => t.isImage));
    }

    async _makePdf() {
        const images = this._selected().filter(t => t.isImage).map(t => t.uri);
        this._busy = true;
        this._pdf.label = _('Working…');
        this._syncActions();
        try {
            const uri = await this._shelf.makePdf(images);
            this._peek('emblem-ok-symbolic', _('%s is ready').format(fileName(uri)));
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            console.warn(`Ayvon: PDF: ${e.message}`);
            this._peek('dialog-warning-symbolic', _('Could not make the PDF'));
        }
        this._busy = false;
        this._pdf.label = _('Make PDF');
        this._syncActions();
    }
});
