import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {list, read} from './sensors.js';

const PCI = '/sys/bus/pci/devices';
const DISPLAY_CLASS = '0x03';
const VENDORS = {'0x1002': 'AMD', '0x10de': 'NVIDIA', '0x8086': 'Intel'};

function readNumber(path) {
    const value = path ? parseInt(read(path)) : NaN;
    return Number.isNaN(value) ? null : value;
}

const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

/** AMD: the driver itself reports how busy the card is. */
function amdReader(dir) {
    const path = `${dir}/gpu_busy_percent`;
    return exists(path) ? () => {
        const percent = readNumber(path);
        return percent === null ? null : percent / 100;
    } : null;
}

/** Intel: the time not spent in the idle state (RC6) between two samples. */
function intelReader(dir) {
    const card = list(`${dir}/drm`).find(name => name.startsWith('card'));
    const i915 = `${dir}/drm/${card}/gt/gt0`;
    const path = [`${i915}/rc6_residency_ms`, `${dir}/tile0/gt0/gtidle/idle_residency_ms`].find(exists);
    if (!path || read(`${i915}/rc6_enable`).trim() === '0')
        return null;
    let last = null;
    const sample = () => {
        const previous = last;
        const idle = readNumber(path);
        last = idle === null ? null : {idle, now: GLib.get_monotonic_time() / 1000};
        if (!last || !previous || idle < previous.idle)
            return null;
        return Math.min(1, Math.max(0, 1 - (idle - previous.idle) / (last.now - previous.now)));
    };
    sample.reset = () => (last = null);
    return sample;
}

/** @returns {Array} the graphics cards whose usage can be read */
function findCards() {
    const cards = [];
    for (const id of list(PCI).sort()) {
        const dir = `${PCI}/${id}`;
        const vendor = VENDORS[read(`${dir}/vendor`).trim()];
        if (!vendor || !read(`${dir}/class`).startsWith(DISPLAY_CLASS))
            continue;
        const card = {id, vendor, dir};
        if (vendor === 'NVIDIA') {
            // Nothing in /sys, and the open nouveau driver does not report usage
            if (!exists(`${dir}/driver/module/drivers/pci:nvidia`) || !GLib.find_program_in_path('nvidia-smi'))
                continue;
        } else {
            card.read = vendor === 'AMD' ? amdReader(dir) : intelReader(dir);
            if (!card.read)
                continue;
            const [hwmon] = list(`${dir}/hwmon`);
            card.temperature = hwmon ? `${dir}/hwmon/${hwmon}/temp1_input` : null;
        }
        cards.push(card);
    }
    for (const card of cards) {
        const same = cards.filter(c => c.vendor === card.vendor);
        card.name = same.length > 1 ? `${card.vendor} ${same.indexOf(card) + 1}` : card.vendor;
    }
    return cards;
}

/** Usage and temperature of every graphics card. */
export class GpuMeter {
    constructor() {
        this._cards = findCards();
        this._cancellable = new Gio.Cancellable();
    }

    get names() {
        return this._cards.map(card => card.name);
    }

    reset() {
        this._cards.forEach(card => card.read?.reset?.());
    }

    /**
     * @returns {Promise<Array>} for each card {asleep, usage, temperature}; usage is 0..1,
     * and it and the temperature are null when unknown
     */
    async sample() {
        const readings = this._cards.map(card => {
            // Reading would wake up a card that a laptop has turned off to save power
            if (read(`${card.dir}/power/runtime_status`).trim() === 'suspended')
                return {asleep: true, usage: null, temperature: null};
            const temperature = readNumber(card.temperature);
            return {
                asleep: false,
                usage: card.read?.() ?? null,
                temperature: temperature === null ? null : Math.round(temperature / 1000),
            };
        });
        const awake = this._cards.filter((card, i) => card.vendor === 'NVIDIA' && !readings[i].asleep);
        if (awake.length) {
            const found = await this._askNvidia(awake.map(card => card.id));
            this._cards.forEach((card, i) => Object.assign(readings[i], found.get(card.id)));
        }
        return readings;
    }

    async _askNvidia(ids) {
        const process = Gio.Subprocess.new([
            'nvidia-smi', `--id=${ids.join(',')}`, '--format=csv,noheader,nounits',
            '--query-gpu=pci.bus_id,utilization.gpu,temperature.gpu',
        ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const output = await new Promise((resolve, reject) => {
            process.communicate_utf8_async(null, this._cancellable, (_process, res) => {
                try {
                    resolve(process.communicate_utf8_finish(res)[1]);
                } catch (e) {
                    process.force_exit();
                    reject(e);
                }
            });
        });
        const number = text => {
            const value = parseInt(text); // "[N/A]" when the card does not support it
            return Number.isNaN(value) ? null : value;
        };
        return new Map(output.trim().split('\n').map(line => {
            const [bus, usage, temperature] = line.split(',').map(part => part.trim());
            const percent = number(usage);
            // 00000000:01:00.0 here, 0000:01:00.0 in /sys
            return [bus.toLowerCase().slice(-12), {
                usage: percent === null ? null : percent / 100,
                temperature: number(temperature),
            }];
        }));
    }

    destroy() {
        this._cancellable.cancel();
    }
}
