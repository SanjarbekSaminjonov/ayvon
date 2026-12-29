import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {CpuMeter, memory, read, Sensors} from './sensors.js';
import {CENTER, column, label, row} from './ui.js';

const INTERVAL = 1500;
const HISTORY = 60;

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
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this._sensors = new Sensors();
        this._meter = new CpuMeter();
        this._history = [];
        this._timeoutId = 0;

        this.add_child(label(_('This computer'), 'ayvon-title', {x_align: CENTER}));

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
        this._memory = stat(_('Memory'));
        if (this._sensors.temperature !== null)
            this._temp = stat(_('Temperature'));
        if (this._sensors.battery !== null)
            this._batteryValue = stat(_('Battery'));
        this._disk = stat(_('Free space'));
        this.add_child(values);

        this._graph = new St.DrawingArea({style_class: 'ayvon-accent', x_expand: true, height: 38});
        this._graph.connect('repaint', () => this._draw());
        this.add_child(this._graph);
        this._net = label('', 'ayvon-dim ayvon-net', {x_align: CENTER});
        this.add_child(this._net);

        this.connect('notify::mapped', () => this._syncPolling());
        this.connect('destroy', () => this._stop());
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
            this._cpu.text = `${Math.round(cpu * 100)}%`;
            this._history.push(cpu);
            this._history = this._history.slice(-HISTORY);
            this._graph.queue_repaint();
        }
        this._memory.text = `${(memory().used / 2 ** 30).toFixed(1)} GB`;
        if (this._temp)
            this._temp.text = `${this._sensors.temperature ?? '–'}°`;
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
        const y = v => height - 2 - v * (height - 4);
        const color = this._graph.get_theme_node().get_foreground_color();

        cr.setSourceRGBA(1, 1, 1, 0.10);
        cr.rectangle(0, height - 1, width, 1);
        cr.fill();
        if (this._history.length > 1) {
            this._history.forEach((v, i) => cr.lineTo(start + i * step, y(v)));
            cr.setSourceColor(color);
            cr.setLineWidth(2);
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
