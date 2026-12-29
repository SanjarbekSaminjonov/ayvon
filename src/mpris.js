import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {createSession, fetchBytes} from './net.js';

const PREFIX = 'org.mpris.MediaPlayer2.';
const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';

const COVER_DAYS = 30;

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

const PlayerProxy = Gio.DBusProxy.makeProxyWrapper(`<node>
<interface name="${PLAYER}">
  <method name="PlayPause"/><method name="Next"/><method name="Previous"/>
  <method name="Seek"><arg type="x" direction="in"/></method>
  <method name="SetPosition"><arg type="o" direction="in"/><arg type="x" direction="in"/></method>
  <signal name="Seeked"><arg type="x"/></signal>
  <property name="PlaybackStatus" type="s" access="read"/>
  <property name="LoopStatus" type="s" access="readwrite"/>
  <property name="Metadata" type="a{sv}" access="read"/>
  <property name="CanGoNext" type="b" access="read"/>
  <property name="CanGoPrevious" type="b" access="read"/>
  <property name="CanPlay" type="b" access="read"/>
  <property name="CanSeek" type="b" access="read"/>
</interface></node>`);

const RootProxy = Gio.DBusProxy.makeProxyWrapper(`<node>
<interface name="org.mpris.MediaPlayer2">
  <method name="Raise"/>
  <property name="Identity" type="s" access="read"/>
  <property name="DesktopEntry" type="s" access="read"/>
</interface></node>`);

const str = v => typeof v === 'string' ? v : '';

class Player extends Signals.EventEmitter {
    constructor(busName) {
        super();
        this.busName = busName;
        this.lastActive = 0;
        this._cancellable = new Gio.Cancellable();
        const onReady = (_p, error) => {
            if (!error)
                this._onChanged();
        };
        this._root = new RootProxy(Gio.DBus.session, busName, PATH, onReady, this._cancellable);
        this._proxy = new PlayerProxy(Gio.DBus.session, busName, PATH, onReady, this._cancellable);
        this._propsId = this._proxy.connect('g-properties-changed', () => this._onChanged());
        this._seekedId = this._proxy.connectSignal('Seeked', () => this.emit('seeked'));
    }

    _onChanged() {
        if (this.playing)
            this.lastActive = Date.now();
        this.emit('changed');
    }

    get _meta() {
        const meta = {};
        const raw = this._proxy.Metadata ?? {};
        for (const key in raw)
            meta[key] = raw[key].deepUnpack();
        return meta;
    }

    get usable() {
        return !!this._proxy.CanPlay && !!this.title;
    }

    get playing() {
        return this._proxy.PlaybackStatus === 'Playing';
    }

    get title() {
        return str(this._meta['xesam:title']);
    }

    /** Empty when the player does not report an artist. */
    get performer() {
        const artist = this._meta['xesam:artist'];
        return Array.isArray(artist) ? artist.filter(a => str(a)).join(', ') : str(artist);
    }

    get artist() {
        return this.performer || str(this._root.Identity);
    }

    get artUrl() {
        return str(this._meta['mpris:artUrl']);
    }

    /** Track length in microseconds, 0 for live streams. */
    get length() {
        const length = Number(this._meta['mpris:length'] ?? 0);
        // Some players report INT64_MAX for live streams
        return length > 0 && length < 7 * 86400e6 ? length : 0;
    }

    get canSeek() {
        return !!this._proxy.CanSeek && this.length > 0;
    }

    get canNext() {
        return !!this._proxy.CanGoNext;
    }

    get canPrevious() {
        return !!this._proxy.CanGoPrevious;
    }

    /** Null when the player does not support looping. */
    get loop() {
        return this._proxy.LoopStatus ?? null;
    }

    toggleLoop() {
        if (this.loop !== null)
            this._proxy.LoopStatus = this.loop === 'None' ? 'Track' : 'None';
    }

    playPause() {
        this._proxy.PlayPauseAsync().catch(logError);
    }

    next() {
        this._proxy.NextAsync().catch(logError);
    }

    previous() {
        this._proxy.PreviousAsync().catch(logError);
    }

    async getPosition() {
        const reply = await new Promise((resolve, reject) => {
            Gio.DBus.session.call(this.busName, PATH,
                'org.freedesktop.DBus.Properties', 'Get',
                new GLib.Variant('(ss)', [PLAYER, 'Position']),
                null, Gio.DBusCallFlags.NONE, 1000, this._cancellable,
                (bus, res) => {
                    try {
                        resolve(bus.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
        return Number(reply.recursiveUnpack()[0]);
    }

    async seekTo(position) {
        const track = this._meta['mpris:trackid'];
        try {
            if (GLib.Variant.is_object_path(str(track)))
                await this._proxy.SetPositionAsync(track, position);
            else
                await this._proxy.SeekAsync(position - await this.getPosition());
        } catch (e) {
            console.warn(`Ayvon: ${this.busName} refused to seek: ${e.message}`);
        }
    }

    raise() {
        const entry = str(this._root.DesktopEntry);
        const app = entry && Shell.AppSystem.get_default().lookup_app(`${entry}.desktop`);
        if (app)
            app.activate();
        else
            this._root.RaiseAsync().catch(logError);
    }

    destroy() {
        this._cancellable.cancel();
        this._proxy.disconnect(this._propsId);
        this._proxy.disconnectSignal(this._seekedId);
        this.disconnectAll();
    }
}

/** Watches all MPRIS players and exposes the most relevant one as `current`. */
export class Media extends Signals.EventEmitter {
    constructor() {
        super();
        this._players = new Map();
        this.current = null;
        this._cancellable = new Gio.Cancellable();
        this._watchId = Gio.DBus.session.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', PREFIX.slice(0, -1),
            Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_c, _s, _p, _i, _n, params) => {
                const [name, , owner] = params.deepUnpack();
                this._remove(name);
                if (owner)
                    this._add(name);
            });
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'ListNames', null, null,
            Gio.DBusCallFlags.NONE, -1, this._cancellable, (bus, res) => {
                try {
                    const [names] = bus.call_finish(res).deepUnpack();
                    names.filter(n => n.startsWith(PREFIX)).forEach(n => this._add(n));
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        logError(e);
                }
            });
    }

    _add(name) {
        if (this._players.has(name))
            return;
        const player = new Player(name);
        this._players.set(name, player);
        player.connect('changed', () => this._pick());
        player.connect('seeked', () => {
            if (player === this.current)
                this.emit('seeked');
        });
    }

    _remove(name) {
        const player = this._players.get(name);
        if (!player)
            return;
        this._players.delete(name);
        player.destroy();
        this._pick();
    }

    _pick() {
        const usable = [...this._players.values()].filter(p => p.usable);
        usable.sort((a, b) => b.playing - a.playing || b.lastActive - a.lastActive);
        // Do not jump between two players that are both playing
        if (!(this.current?.playing && usable.includes(this.current)))
            this.current = usable[0] ?? null;
        this.emit('changed');
    }

    destroy() {
        this._cancellable.cancel();
        Gio.DBus.session.signal_unsubscribe(this._watchId);
        this._players.forEach(p => p.destroy());
        this._players.clear();
        this.disconnectAll();
    }
}

/** Turns cover art URLs into local files, since St can only show those. */
export class CoverCache {
    constructor() {
        this._dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'ayvon', 'covers']);
        this._session = createSession();
        this._cancellable = new Gio.Cancellable();
        this._prune().catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                logError(e);
        });
    }

    /** Removes covers that were downloaded more than a month ago. */
    async _prune() {
        const dir = Gio.File.new_for_path(this._dir);
        const oldest = Date.now() / 1000 - COVER_DAYS * 86400;
        const files = await dir.enumerate_children_async('standard::name,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancellable);
        for await (const info of files) {
            if (info.get_modification_date_time().to_unix() < oldest)
                await dir.get_child(info.get_name()).delete_async(GLib.PRIORITY_LOW, this._cancellable);
        }
    }

    async resolve(url) {
        if (url.startsWith('file://'))
            return Gio.File.new_for_uri(url).get_path();
        if (!/^https?:\/\//.test(url))
            return null;

        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, url, -1);
        const path = GLib.build_filenamev([this._dir, name]);
        if (GLib.file_test(path, GLib.FileTest.EXISTS))
            return path;

        const bytes = await fetchBytes(this._session, url);
        if (bytes.get_size() > 5e6)
            return null;
        GLib.mkdir_with_parents(this._dir, 0o700);
        await Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.PRIVATE, this._cancellable);
        return path;
    }

    destroy() {
        this._cancellable.cancel();
        this._session.abort();
    }
}
