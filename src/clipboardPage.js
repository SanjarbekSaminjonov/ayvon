import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {fileName} from './store.js';
import {CENTER, column, icon, iconButton, label, pillButton, px, row} from './ui.js';

const PREVIEW = 300; // characters
const IMAGE_SIZE = 92;
const WHEEL_STEP = 80;
const KIND_ICONS = {
    text: 'format-justify-left-symbolic',
    link: 'insert-link-symbolic',
    color: 'color-select-symbolic',
    image: 'image-x-generic-symbolic',
    files: 'folder-symbolic',
};

function age(time) {
    const minutes = Math.floor((Date.now() - time) / 60000);
    if (minutes < 1)
        return _('now');
    return minutes < 60 ? _('%d min').format(minutes) : _('%d h').format(Math.floor(minutes / 60));
}

/** What the search looks through. */
function searchText({text, uris}) {
    return (text ?? uris?.map(fileName).join(' ') ?? '').toLowerCase();
}

/** Text over several lines, cut off where the card ends. */
function paragraph(text, styleClass, params = {}) {
    const actor = label(text, styleClass, {y_align: Clutter.ActorAlign.FILL, x_expand: true, ...params});
    actor.clutter_text.set({
        line_wrap: true,
        line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.END,
    });
    return actor;
}

const Card = GObject.registerClass(
class AyvonClipCard extends St.Widget {
    _init({item, pick, remove}) {
        super._init({layout_manager: new Clutter.BinLayout(), reactive: true, track_hover: true});
        this.item = item;
        const box = column('ayvon-clip-box', {x_expand: true, y_expand: true});
        this.button = new St.Button({
            style_class: `ayvon-clip ayvon-clip-${item.kind}`, child: box, can_focus: true,
            x_expand: true, y_expand: true,
        });
        this.button.connect('clicked', pick);
        this.add_child(this.button);
        this._fill(box);

        const footer = row('ayvon-clip-footer');
        footer.add_child(icon(KIND_ICONS[item.kind], 12));
        footer.add_child(label(age(item.time), null));
        box.add_child(footer);

        // Not inside the button, which would be clicked as well
        this._remove = iconButton('window-close-symbolic', 12, _('Remove'), remove, 'ayvon-clip-remove');
        this._remove.set({
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
            can_focus: false, opacity: 0,
        });
        this.add_child(this._remove);
        this.connect('notify::hover', () => this._remove.ease({
            opacity: this.hover ? 255 : 0, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        }));
        this.button.connect('key-press-event', (_button, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Delete)
                return Clutter.EVENT_PROPAGATE;
            remove();
            return Clutter.EVENT_STOP;
        });
    }

    _fill(box) {
        const {kind, text, uris, icon: gicon} = this.item;
        if (kind === 'image') {
            box.add_child(new St.Icon({gicon, icon_size: IMAGE_SIZE, x_align: CENTER, x_expand: true, y_expand: true}));
            this.button.accessible_name = _('Image');
        } else if (kind === 'files') {
            box.add_child(icon('text-x-generic-symbolic', 28, {x_align: Clutter.ActorAlign.START, style_class: 'ayvon-accent'}));
            const more = uris.length - 1;
            box.add_child(paragraph(fileName(uris[0]), 'ayvon-clip-title', {y_expand: !more}));
            if (more)
                box.add_child(paragraph(ngettext('and %d more', 'and %d more', more).format(more), 'ayvon-clip-text', {y_expand: true}));
        } else if (kind === 'link') {
            const [, site, rest] = text.trim().match(/^(?:https?:\/\/)?(?:www\.)?([^/?#]+)(.*)$/i);
            const title = label(site, 'ayvon-clip-title ayvon-accent');
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            box.add_child(title);
            box.add_child(paragraph(rest.replace(/^\//, '').slice(0, PREVIEW), 'ayvon-clip-text', {y_expand: true}));
        } else if (kind === 'color') {
            const color = text.trim();
            const [r, g, b] = (color.length === 4 ? [...color.slice(1)].map(c => c + c) : color.slice(1).match(/../g))
                .map(part => parseInt(part, 16));
            const dark = 0.299 * r + 0.587 * g + 0.114 * b > 150;
            this.button.style = `background-color: ${color}; color: ${dark ? '#111111' : '#ffffff'};`;
            box.add_child(label(color.toUpperCase(), 'ayvon-clip-color', {x_align: CENTER, y_expand: true}));
        } else {
            box.add_child(paragraph(text.trim().slice(0, PREVIEW), 'ayvon-clip-text', {y_expand: true}));
        }
    }
});

export const ClipboardPage = GObject.registerClass(
class AyvonClipboardPage extends St.Widget {
    _init({clipboard, close, peek, startTyping, stopTyping}) {
        super._init({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._clipboard = clipboard;
        this._close = close;
        this._peek = peek;
        this._stopTyping = stopTyping;

        this._empty = column('ayvon-empty', {x_align: CENTER, y_align: CENTER, x_expand: true, y_expand: true});
        this._empty.add_child(icon('edit-paste-symbolic', 34, {x_align: CENTER, style_class: 'ayvon-accent'}));
        this._emptyText = label('', 'ayvon-title', {x_align: CENTER});
        this._emptyHint = paragraph('', 'ayvon-dim ayvon-clip-hint', {x_align: CENTER, x_expand: false});
        this._emptyHint.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; // else a single line on GNOME 46
        this._empty.add_child(this._emptyText);
        this._empty.add_child(this._emptyHint);
        this._turnOn = pillButton(_('Turn on'), () => (clipboard.enabled = true));
        this._empty.add_child(this._turnOn);
        this.add_child(this._empty);

        this._box = column('ayvon-page ayvon-clips', {x_expand: true, y_expand: true});
        const top = row('ayvon-actions', {x_expand: true});
        this._entry = new St.Entry({
            style_class: 'ayvon-entry', hint_text: _('Search what you copied'), can_focus: true,
            x_expand: true, y_align: CENTER,
        });
        this._entry.set_primary_icon(icon('edit-find-symbolic', 15, {style_class: 'ayvon-dim'}));
        this._entry.connect('captured-event', (_entry, event) => {
            // Opened with the pointer, the notch does not have the keyboard yet
            if (event.type() === Clutter.EventType.BUTTON_PRESS)
                startTyping(this._entry);
            return Clutter.EVENT_PROPAGATE;
        });
        this._entry.clutter_text.connect('text-changed', () => this._sync());
        this._entry.clutter_text.connect('activate', () => {
            const [first] = this._cards.get_children();
            if (first)
                this._pick(first.item);
        });
        // Down goes to the newest card, not to the one below the middle of the entry
        this._entry.clutter_text.connect('key-press-event', (_text, event) => {
            const [first] = this._cards.get_children();
            if (event.get_key_symbol() !== Clutter.KEY_Down || !first)
                return Clutter.EVENT_PROPAGATE;
            first.button.grab_key_focus();
            return Clutter.EVENT_STOP;
        });
        top.add_child(this._entry);
        top.add_child(iconButton('user-trash-symbolic', 16, _('Clear the history'), () => clipboard.clear()));
        this._box.add_child(top);

        this._cards = row('ayvon-clip-cards');
        this._scroll = new St.ScrollView({
            style_class: 'hfade ayvon-clip-scroll',
            x_expand: true,
            y_expand: true,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            child: this._cards,
        });
        // Let a plain mouse wheel scroll sideways too
        this._scroll.connect('scroll-event', (_scroll, event) => {
            const step = {
                [Clutter.ScrollDirection.UP]: -px(WHEEL_STEP),
                [Clutter.ScrollDirection.DOWN]: px(WHEEL_STEP),
            }[event.get_scroll_direction()];
            if (!step)
                return Clutter.EVENT_PROPAGATE;
            this._scroll.hadjustment.value += step;
            return Clutter.EVENT_STOP;
        });
        this._box.add_child(this._scroll);
        this._nothing = label(_('Nothing found'), 'ayvon-dim', {x_align: CENTER, x_expand: true, y_expand: true});
        this._box.add_child(this._nothing);
        this.add_child(this._box);

        const id = clipboard.connect('changed', () => {
            // Do not move the cards while the notch closes after a click on one
            if (!this._picked)
                this._sync();
        });
        this.connect('destroy', () => clipboard.disconnect(id));
        this.connect('notify::mapped', () => {
            this._picked = false;
            if (this.mapped) {
                this._entry.text = '';
                this._scroll.hadjustment.value = 0;
                this._sync();
            }
        });
        this._sync();
    }

    /** For the keyboard: type to search, Enter copies the first one. */
    takeFocus() {
        if (!this._box.visible)
            return false;
        this._entry.grab_key_focus();
        return true;
    }

    /** @returns {boolean} false when there is nothing to go back from */
    goBack() {
        if (!this._entry.text)
            return false;
        this._entry.text = '';
        this._entry.grab_key_focus();
        return true;
    }

    _pick(item) {
        this._picked = true;
        this._close();
        this._clipboard.copy(item);
        this._peek('edit-copy-symbolic', _('Copied'));
    }

    _hasFocus() {
        const focus = global.stage.key_focus;
        return !!focus && this.contains(focus);
    }

    _sync() {
        const hadFocus = this._hasFocus();
        this._fill();
        // What had the focus may be gone, the keyboard must not be left without one
        if (hadFocus && !this._hasFocus()) {
            if (this._box.visible)
                this._entry.grab_key_focus();
            else
                this._stopTyping();
        }
    }

    _fill() {
        const {items, enabled} = this._clipboard;
        this._empty.visible = !items.length;
        this._box.visible = items.length > 0;
        this._turnOn.visible = !enabled;
        this._emptyText.text = enabled ? _('Nothing copied yet') : _('Keep what you copy at hand');
        this._emptyHint.text = enabled ? _('Text, links, images and files will appear here')
            : _('Only in memory, until you log out. What password managers mark as secret is left out.');
        if (!this.mapped)
            return; // filled when it is opened

        const query = this._entry.text.trim().toLowerCase();
        const found = items.filter(item => !query || searchText(item).includes(query));
        const focused = this._cards.get_children().findIndex(card => card.button.has_key_focus());
        this._cards.destroy_all_children();
        for (const item of found) {
            const card = new Card({
                item,
                pick: () => this._pick(item),
                remove: () => this._clipboard.remove(item),
            });
            card.button.connect('key-focus-in', () => this._reveal(card));
            this._cards.add_child(card);
        }
        this._scroll.visible = found.length > 0;
        this._nothing.visible = !found.length;
        if (focused >= 0) {
            // The card that had the focus is gone, go on with its neighbour
            const card = this._cards.get_child_at_index(Math.min(focused, found.length - 1));
            (card?.button ?? this._entry).grab_key_focus();
        }
    }

    _reveal(card) {
        const {hadjustment: adjustment} = this._scroll;
        const {x1, x2} = card.get_allocation_box();
        const margin = px(24);
        if (x1 - margin < adjustment.value)
            adjustment.value = x1 - margin;
        else if (x2 + margin > adjustment.value + adjustment.page_size)
            adjustment.value = x2 + margin - adjustment.page_size;
    }
});
