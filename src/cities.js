import GLib from 'gi://GLib';

import {fetchJson} from './net.js';

const SEARCH = 'https://geocoding-api.open-meteo.com/v1/search';
const MAX_RESULTS = 5;
// A request only matches names in its own language, so a city is looked up in several
const LANGUAGES = [...new Set([GLib.get_language_names()[0].slice(0, 2), 'en', 'uz', 'ru'])]
    .filter(language => /^[a-z]{2}$/.test(language));

/** The service writes Uzbek gʻ as gh and leaves out other apostrophes. */
function spelled(text, language) {
    return language === 'uz'
        ? text.replace(/(g)[ʻʼ‘’'`]/gi, '$1h').replace(/[ʻʼ‘’'`]/g, '') : text;
}

/**
 * Looks up cities by name.
 *
 * @returns {Promise<{name: string, region: string, latitude: number, longitude: number}[]>}
 *   exact matches first, then larger cities
 */
export async function findCities(session, query) {
    const text = query.trim();
    if (text.length < 2)
        return [];
    const answers = await Promise.allSettled(LANGUAGES.map(language => fetchJson(session,
        `${SEARCH}?name=${encodeURIComponent(spelled(text, language))}&count=10&language=${language}`)));
    if (answers.every(({status}) => status === 'rejected'))
        throw answers[0].reason;

    const found = new Map();
    answers.forEach(({value}, i) => {
        const wanted = spelled(text, LANGUAGES[i]).toLowerCase();
        for (const place of value?.results ?? []) {
            // Leaves out airports, mountains and the like
            if (!place.feature_code?.startsWith('PPL'))
                continue;
            // Shown in the first language, but may have been typed in any of them
            const {name, admin1, country, latitude, longitude, population} = place;
            const city = found.get(place.id) ?? {
                name, latitude, longitude, region: [admin1, country].filter(Boolean).join(', '),
                population: population ?? 0,
            };
            city.exact ||= name.toLowerCase() === wanted;
            found.set(place.id, city);
        }
    });
    const shown = new Set();
    return [...found.values()]
        .sort((a, b) => b.exact - a.exact || b.population - a.population)
        .filter(({name, region}) => {
            // Villages of the same name in one region cannot be told apart
            const text = `${name}, ${region}`;
            return !shown.has(text) && shown.add(text);
        })
        .slice(0, MAX_RESULTS);
}
