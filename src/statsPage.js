import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {connectedDevices} from './devices.js';
import {GpuMeter} from './gpu.js';
import {CpuMeter, memory, read, Sensors} from './sensors.js';
import {CENTER, column, icon, label, makeVertical, px, row} from './ui.js';

const INTERVAL = 1500;
const HISTORY = 60;
const DEVICES_EVERY = 4; // updates: batteries change slowly
const MAX_NAMED = 2; // more devices only fit without their names
const LOW = 15; // percent
const MAX_WARM = 3; // with more graphics cards there is no room for their temperatures

/** "12% · 45°", without what is unknown. */
function load(usage, temperature) {
    return [usage === null ? null : `${Math.round(usage * 100)}%`, temperature === null ? null : `${temperature}°`]
        .filter(part => part !== null).join(' · ') || '–';
}

function rate(bytes) {
    if (bytes >= 1e6)
        return `${(bytes / 1e6).toFixed(1)} MB/s`;
    return `${Math.round(bytes / 1e3)} KB/s`;
}

export const StatsPage = GObject.registerClass(
class AyvonStatsPage extends St.BoxLayout {
    _init() {
        super._init({
            style_class: 'ayvon-page',
            x_expand: true,
            y_expand: true,
        });
        makeVertical(this);
        this._sensors = new Sensors();
        this._meter = new CpuMeter();
        this._gpus = new GpuMeter();
        this._history = [];
        this._timeoutId = 0;

        this._title = label(_('This computer'), 'ayvon-title', {x_align: CENTER});
        this.add_child(this._title);
        // Takes the place of the title
        this._devices = row('ayvon-devices', {x_align: CENTER, visible: false});
        this.add_child(this._devices);
        this._cancellable = new Gio.Cancellable();

        const values = row(null, {x_expand: true, y_expand: true, y_align: CENTER});
        const stat = name => {
            const box = column('ayvon-stat', {x_expand: true});
            const value = label('–', 'ayvon-stat-value', {x_align: CENTER});
            box.add_child(value);
            box.add_child(label(name, 'ayvon-dim', {x_align: CENTER}));
            values.add_child(box);
            return value;
        };
        this._cpu = stat(_('Processor'));
        const names = this._gpus.names;
        // One card fits among the others, more get a line of their own
        this._gpuValues = names.length === 1 ? [stat(_('Graphics'))] : [];
        this._memory = stat(_('Memory'));
        if (this._sensors.battery !== null)
            this._batteryValue = stat(_('Battery'));
        this._disk = stat(_('Free space'));
        if (values.get_n_children() > 4)
            values.add_style_class_name('ayvon-stats-narrow');
        this.add_child(values);
        if (names.length > 1)
            this.add_child(this._buildGpus(names));

        this._graph = new St.DrawingArea({style_class: 'ayvon-accent', x_expand: true, height: px(38)});
        this._graph.connect('repaint', () => this._draw());
        this.add_child(this._graph);
        this._net = label('', 'ayvon-dim ayvon-net', {x_align: CENTER});
        this.add_child(this._net);

        this.connect('notify::mapped', () => this._syncPolling());
        this.connect('destroy', () => {
            this._stop();
            this._gpus.destroy();
            this._cancellable.cancel();
        });
    }

    _buildGpus(names) {
        const line = row('ayvon-gpus', {x_align: CENTER});
        for (const name of names) {
            const box = row('ayvon-gpu');
            box.add_child(label(name, 'ayvon-dim', {y_align: CENTER}));
            const value = label('–', 'ayvon-small-value', {y_align: CENTER});
            box.add_child(value);
            line.add_child(box);
            this._gpuValues.push(value);
        }
        return line;
    }

    _syncPolling() {
        if (!this.mapped) {
            this._stop();
            return;
        }
        if (this._timeoutId)
            return;
        // Readings from the last time the page was open are out of date
        this._meter.reset();
        this._gpus.reset();
        this._updates = 0;
        this._lastNet = null;
        this._update();
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._update();
            this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, INTERVAL, () => {
                this._update();
                return GLib.SOURCE_CONTINUE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _stop() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
    }

    _update() {
        const cpu = this._meter.sample();
        if (cpu !== null) {
            this._cpu.text = load(cpu, this._sensors.temperature);
            this._history.push(cpu);
            this._history = this._history.slice(-HISTORY);
            this._graph.queue_repaint();
        }
        this._memory.text = `${(memory().used / 2 ** 30).toFixed(1)} GB`;
        if (this._batteryValue)
            this._batteryValue.text = `${this._sensors.battery ?? '–'}%`;

        // Physical cards only, so that bridges and VPNs are not counted twice
        const now = GLib.get_monotonic_time();
        let rx = 0, tx = 0;
        for (const line of read('/proc/net/dev').split('\n').slice(2)) {
            const [name, rest] = line.split(':');
            if (!rest || !GLib.file_test(`/sys/class/net/${name.trim()}/device`, GLib.FileTest.EXISTS))
                continue;
            const fields = rest.trim().split(/\s+/).map(Number);
            rx += fields[0];
            tx += fields[8];
        }
        if (this._lastNet) {
            const seconds = (now - this._lastNet.now) / 1e6;
            this._net.text = `↓ ${rate((rx - this._lastNet.rx) / seconds)}     ↑ ${rate((tx - this._lastNet.tx) / seconds)}`;
        }
        this._lastNet = {rx, tx, now};

        this._updateDisk();
        const report = e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                logError(e);
        };
        this._updateGpus().catch(report);
        if (this._updates++ % DEVICES_EVERY === 0)
            this._updateDevices().catch(report);
    }

    async _updateDevices() {
        const devices = await connectedDevices(this._cancellable).catch(e => {
            if (this._cancellable.is_cancelled())
                throw e;
            return []; // UPower is not running
        });
        if (this._cancellable.is_cancelled())
            return;
        this._devices.destroy_all_children();
        for (const {name, icon: iconName, percent} of devices) {
            const box = row('ayvon-device', {accessible_name: name});
            box.add_child(icon(iconName, 16, {style_class: 'ayvon-dim'}));
            if (name && devices.length <= MAX_NAMED) {
                const text = label(name, `ayvon-dim ${devices.length === 1 ? '' : 'ayvon-device-name'}`);
                text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                box.add_child(text);
            }
            box.add_child(label(`${percent}%`, percent <= LOW ? 'ayvon-small-value ayvon-low' : 'ayvon-small-value'));
            this._devices.add_child(box);
        }
        this._devices.visible = devices.length > 0;
        this._title.visible = !devices.length;
    }

    async _updateGpus() {
        if (!this._gpuValues.length || this._askingGpus)
            return;
        this._askingGpus = true;
        try {
            const readings = await this._gpus.sample();
            if (!this._timeoutId)
                return; // closed or destroyed meanwhile
            readings.forEach(({asleep, usage, temperature}, i) => {
                this._gpuValues[i].text = asleep ? _('Asleep')
                    : load(usage, readings.length > MAX_WARM ? null : temperature);
            });
        } finally {
            this._askingGpus = false;
        }
    }

    _updateDisk() {
        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::free', GLib.PRIORITY_LOW, null, (file, res) => {
                try {
                    const free = file.query_filesystem_info_finish(res)
                        .get_attribute_uint64('filesystem::free');
                    if (this._timeoutId)
                        this._disk.text = `${Math.round(free / 1e9)} GB`;
                } catch (e) {
                    logError(e);
                }
            });
    }

    _draw() {
        const cr = this._graph.get_context();
        const [width, height] = this._graph.get_surface_size();
        const step = width / (HISTORY - 1);
        const start = width - (this._history.length - 1) * step;
        const y = v => height - px(2) - v * (height - px(4));
        const color = this._graph.get_theme_node().get_foreground_color();

        cr.setSourceRGBA(1, 1, 1, 0.10);
        cr.rectangle(0, height - px(1), width, px(1));
        cr.fill();
        if (this._history.length > 1) {
            this._history.forEach((v, i) => cr.lineTo(start + i * step, y(v)));
            cr.setSourceColor(color);
            cr.setLineWidth(px(2));
            cr.strokePreserve();
            cr.lineTo(width, height);
            cr.lineTo(start, height);
            cr.closePath();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 0.16);
            cr.fill();
        }
        cr.$dispose();
    }
});
