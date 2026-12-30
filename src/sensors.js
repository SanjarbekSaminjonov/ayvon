import GLib from 'gi://GLib';

export function read(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';
    }
}

/** Names in a directory, empty when there is no such directory. */
export function list(dir) {
    const names = [];
    try {
        const d = GLib.Dir.open(dir, 0);
        for (let name = d.read_name(); name; name = d.read_name())
            names.push(name);
        d.close();
    } catch {
        // no such directory on this machine
    }
    return names;
}

function findTemperature() {
    const wanted = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'];
    const dir = list('/sys/class/hwmon').map(n => `/sys/class/hwmon/${n}`)
        .find(d => wanted.includes(read(`${d}/name`).trim()));
    return dir ? `${dir}/temp1_input` : null;
}

function findBattery() {
    const name = list('/sys/class/power_supply').find(n => n.startsWith('BAT'));
    return name ? `/sys/class/power_supply/${name}/capacity` : null;
}

/** CPU usage between two consecutive samples. */
export class CpuMeter {
    reset() {
        this._last = null;
    }

    /** @returns {number|null} 0..1, null for the first sample */
    sample() {
        const cpu = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
        const total = cpu.reduce((a, b) => a + b, 0);
        const idle = cpu[3] + cpu[4];
        const last = this._last;
        this._last = {total, idle};
        if (!last || total <= last.total)
            return null;
        return Math.min(1, Math.max(0, 1 - (idle - last.idle) / (total - last.total)));
    }
}

/** Used and total memory in bytes. */
export function memory() {
    const mem = Object.fromEntries(read('/proc/meminfo').split('\n')
        .map(l => l.split(/:\s+/)).filter(p => p.length === 2)
        .map(([k, v]) => [k, parseInt(v) * 1024]));
    return {used: mem.MemTotal - mem.MemAvailable, total: mem.MemTotal};
}

/** Readings are null when the sensor is missing. */
export class Sensors {
    constructor() {
        this._temperature = findTemperature();
        this._battery = findBattery();
    }

    get temperature() {
        const value = this._temperature ? parseInt(read(this._temperature)) : NaN;
        return Number.isNaN(value) ? null : Math.round(value / 1000);
    }

    get battery() {
        const value = this._battery ? parseInt(read(this._battery)) : NaN;
        return Number.isNaN(value) ? null : value;
    }
}
