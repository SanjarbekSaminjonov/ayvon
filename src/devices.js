import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const UPOWER = 'org.freedesktop.UPower';
const UPOWER_PATH = '/org/freedesktop/UPower';
const TIMEOUT = 3000;
const READ_DELAY = 700;
const READ_TRIES = 6;
const QUIET_TIME = 30000; // for a device that keeps losing its connection

// UpDeviceKind of UPower. The first ones are the mains, laptop batteries and UPSes.
const FIRST_PERIPHERAL = 4;
// Mice, keyboards, tablets, pens and touchpads disconnect by themselves when not in use
const SLEEPY = [5, 6, 10, 13, 14];
const ICONS = {
    5: 'input-mouse-symbolic',
    6: 'input-keyboard-symbolic',
    8: 'phone-symbolic',
    9: 'multimedia-player-symbolic',
    10: 'input-tablet-symbolic',
    12: 'input-gaming-symbolic',
    13: 'input-tablet-symbolic',
    14: 'input-touchpad-symbolic',
    17: 'audio-headset-symbolic',
    18: 'audio-speakers-symbolic',
    19: 'audio-headphones-symbolic',
    25: 'camera-photo-symbolic',
};

function call(path, iface, method, parameters, type, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.DBus.system.call(UPOWER, path, iface, method, parameters, new GLib.VariantType(type),
            Gio.DBusCallFlags.NONE, TIMEOUT, cancellable, (connection, res) => {
                try {
                    resolve(connection.call_finish(res).recursiveUnpack()[0]);
                } catch (e) {
                    reject(e);
                }
            });
    });
}

const isPeripheral = device => device.IsPresent && !device.PowerSupply && device.Type >= FIRST_PERIPHERAL;

const describe = ({Model, Type, Percentage}) => ({
    name: Model,
    icon: ICONS[Type] ?? 'bluetooth-active-symbolic',
    percent: Math.round(Percentage),
});

function readDevice(path, cancellable) {
    return call(path, 'org.freedesktop.DBus.Properties', 'GetAll',
        new GLib.Variant('(s)', [`${UPOWER}.Device`]), '(a{sv})', cancellable);
}

/**
 * Batteries of connected devices, over Bluetooth or a receiver, as known to UPower.
 *
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<Array>} {name, icon, percent} for each, the emptiest first
 */
export async function connectedDevices(cancellable) {
    const paths = await call(UPOWER_PATH, UPOWER, 'EnumerateDevices', null, '(ao)', cancellable);
    const devices = await Promise.allSettled(paths.map(path => readDevice(path, cancellable)));
    return devices
        .map(({value}) => value) // none when it was disconnected meanwhile
        .filter(device => device && isPeripheral(device))
        .map(describe)
        .sort((a, b) => a.percent - b.percent);
}

/** Tells when headphones, a phone or the like have been connected. */
export class DeviceWatcher {
    /** @param {Function} onConnected - gets {name, icon, percent}, percent is 0 when unknown */
    constructor(onConnected) {
        this._onConnected = onConnected;
        this._cancellable = new Gio.Cancellable();
        this._timeouts = new Map(); // path of the device -> source
        this._shownAt = new Map(); // name -> time
        this._signalId = Gio.DBus.system.signal_subscribe(UPOWER, UPOWER, 'DeviceAdded', UPOWER_PATH,
            null, Gio.DBusSignalFlags.NONE, (_connection, _sender, _path, _iface, _signal, parameters) =>
                this._readLater(parameters.deepUnpack()[0], READ_TRIES));
    }

    /** The name and the charge may come a little later than the device. */
    _readLater(path, tries) {
        if (this._timeouts.has(path))
            GLib.source_remove(this._timeouts.get(path));
        this._timeouts.set(path, GLib.timeout_add(GLib.PRIORITY_DEFAULT, READ_DELAY, () => {
            this._timeouts.delete(path);
            this._read(path, tries - 1).catch(() => {}); // disconnected again
            return GLib.SOURCE_REMOVE;
        }));
    }

    async _read(path, tries) {
        const device = await readDevice(path, this._cancellable);
        if (this._cancellable.is_cancelled())
            return;
        if (tries && !(device.Model && device.Percentage)) {
            this._readLater(path, tries);
            return;
        }
        if (!isPeripheral(device) || !device.Model || SLEEPY.includes(device.Type))
            return;
        const now = Date.now();
        if (now - (this._shownAt.get(device.Model) ?? 0) < QUIET_TIME)
            return;
        this._shownAt.set(device.Model, now);
        this._onConnected(describe(device));
    }

    destroy() {
        this._cancellable.cancel();
        Gio.DBus.system.signal_unsubscribe(this._signalId);
        this._timeouts.forEach(id => GLib.source_remove(id));
        this._timeouts.clear();
    }
}
