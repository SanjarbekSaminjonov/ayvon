import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const UPOWER = 'org.freedesktop.UPower';
const TIMEOUT = 3000;

// UpDeviceKind of UPower. The first ones are the mains, laptop batteries and UPSes.
const FIRST_PERIPHERAL = 4;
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

/**
 * Batteries of connected devices, over Bluetooth or a receiver, as known to UPower.
 *
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<Array>} {name, icon, percent} for each, the emptiest first
 */
export async function connectedDevices(cancellable) {
    const paths = await call('/org/freedesktop/UPower', UPOWER, 'EnumerateDevices', null, '(ao)', cancellable);
    const devices = await Promise.allSettled(paths.map(path => call(path,
        'org.freedesktop.DBus.Properties', 'GetAll',
        new GLib.Variant('(s)', [`${UPOWER}.Device`]), '(a{sv})', cancellable)));
    return devices
        .map(({value}) => value) // none when it was disconnected meanwhile
        .filter(device => device?.IsPresent && !device.PowerSupply && device.Type >= FIRST_PERIPHERAL)
        .map(({Model, Type, Percentage}) => ({
            name: Model,
            icon: ICONS[Type] ?? 'bluetooth-active-symbolic',
            percent: Math.round(Percentage),
        }))
        .sort((a, b) => a.percent - b.percent);
}
