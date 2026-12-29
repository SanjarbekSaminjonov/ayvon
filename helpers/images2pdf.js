#!@GJS@ -m
// Joins images into one PDF, a page each: gjs -m images2pdf.js OUTPUT IMAGE...

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const POINTS_PER_PIXEL = 72 / 150;

function readJpeg(path) {
    let image = GdkPixbuf.Pixbuf.new_from_file(path).apply_embedded_orientation();
    const {width, height} = image;
    if (image.has_alpha) {
        const page = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
        page.fill(0xffffffff);
        image.composite(page, 0, 0, width, height, 0, 0, 1, 1, GdkPixbuf.InterpType.NEAREST, 255);
        image = page;
    }
    const [, data] = image.save_to_bufferv('jpeg', ['quality'], ['92']);
    return {width, height, data};
}

function writePdf(output, paths) {
    const encoder = new TextEncoder();
    const offsets = [];
    let position = 0;
    const write = data => {
        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        output.write_all(bytes, null);
        position += bytes.length;
    };
    const writeObject = (id, dictionary, stream = null) => {
        offsets[id] = position;
        write(`${id} 0 obj\n${dictionary}\n`);
        if (stream) {
            write('stream\n');
            write(stream);
            write('\nendstream\n');
        }
        write('endobj\n');
    };

    write('%PDF-1.4\n');
    writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
    const pageIds = paths.map((_path, i) => 3 + i * 3);
    writeObject(2, `<< /Type /Pages /Count ${paths.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`);
    paths.forEach((path, i) => {
        const id = pageIds[i];
        const {width, height, data} = readJpeg(path);
        const [w, h] = [width, height].map(pixels => (pixels * POINTS_PER_PIXEL).toFixed(2));
        const content = encoder.encode(`q ${w} 0 0 ${h} 0 0 cm /Image Do Q`);
        writeObject(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
            `/Resources << /XObject << /Image ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
        writeObject(id + 1, `<< /Length ${content.length} >>`, content);
        writeObject(id + 2, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>`, data);
    });

    const start = position;
    const entries = offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`);
    write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${entries.join('')}`);
    write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

const [target, ...paths] = ARGV;
const file = Gio.File.new_for_path(target);
// create() fails if the file exists, so nothing is ever overwritten
const output = file.create(Gio.FileCreateFlags.NONE, null);
try {
    writePdf(output, paths);
    output.close(null);
} catch (e) {
    GLib.unlink(target);
    throw e;
}
