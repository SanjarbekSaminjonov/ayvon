import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

export function createSession() {
    return new Soup.Session({timeout: 15, user_agent: 'ayvon-gnome-shell-extension'});
}

/** @returns {Promise<GLib.Bytes>} response body; rejects on HTTP errors */
export async function fetchBytes(session, url) {
    const message = Soup.Message.new('GET', url);
    if (!message)
        throw new Error('Invalid address');
    const bytes = await new Promise((resolve, reject) => {
        session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            try {
                resolve(s.send_and_read_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
    if (message.get_status() !== Soup.Status.OK)
        throw new Error(`HTTP ${message.get_status()}`);
    return bytes;
}

export async function fetchText(session, url) {
    const bytes = await fetchBytes(session, url);
    return new TextDecoder().decode(bytes.get_data());
}

export async function fetchJson(session, url) {
    return JSON.parse(await fetchText(session, url));
}
