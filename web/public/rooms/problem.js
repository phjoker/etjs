// What a problem report has in it, without what tells who somebody is: soldier
// names, internet addresses and room links are taken out before it is shown to
// the player and sent.

import { MAX_PACKED, pack } from './mailbox.js';

const ROOM_LINK = /#[2-9a-hjkmnp-z]{16}(?![0-9a-z])/gi;
// not after a / or a letter: "Chrome/143.0.0.0" is a version
const IPV4 = /(^|[^\w./])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]*\d)/g;
const IPV6 = /(^|[^\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])/gi;

export const withoutLinks = (text) => String(text).replace(ROOM_LINK, '#[room]');
export const withoutAddresses = (text) => withoutLinks(text).replace(IPV4, '$1[address]').replace(IPV6, '$1[address]');

/** Replaces soldier names, whole words only. @param {Map<string, string>} names name -> what stands there instead */
function withoutNames(text, names) {
	let result = text;
	for (const [name, instead] of names) {
		const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		result = result.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${literal}(?=$|[^\\p{L}\\p{N}])`, 'giu'), (all, start) => start + instead);
	}
	return result;
}

const plainName = (name) => String(name ?? '').replace(/\^./g, '').trim();

/** A match report (report.js) with "Player 1" instead of names. Also returns who was who, to clean other texts. */
export function anonymous(match) {
	const names = new Map();
	const players = {};
	let guests = 0;
	for (const [i, [who, { name, entries }]] of Object.entries(match.players).entries()) {
		for (const each of [String(name ?? '').trim(), plainName(name)]) {
			if (each) {
				names.set(each, `Player ${i + 1}`);
			}
		}
		players[who === 'host' || who === 'me' ? who : `guest ${++guests}`] = { name: `Player ${i + 1}`, entries };
	}
	// the longest first: "Bob" may be a part of "Bob Junior"
	const ordered = new Map([...names].sort(([a], [b]) => b.length - a.length));
	for (const player of Object.values(players)) {
		player.entries = player.entries.map((entry) => (typeof entry.event === 'string' ? { ...entry, event: withoutNames(withoutAddresses(entry.event), ordered) } : entry));
	}
	const { role, map, format, started } = match;
	return { match: { role, map, format, started, players }, names: ordered };
}

/** The notes of the last part of a match, and those around the moments a player marked. */
function shorter(match, part) {
	const all = Object.values(match.players).flatMap(({ entries }) => entries);
	const times = all.map(({ time }) => time);
	const last = times.reduce((a, b) => Math.max(a, b), 0);
	const first = times.reduce((a, b) => Math.min(a, b), last);
	const from = last - (last - first) * part;
	const marks = all.filter(({ mark }) => mark).map(({ time }) => time).slice(-20);
	const near = ({ time }) => time >= from || marks.some((mark) => Math.abs(mark - time) < 30_000 * Math.min(1, part * 8));
	return {
		...match,
		shortened: `the last ${Math.max(1, Math.round((last - from) / 60_000))} min`,
		players: Object.fromEntries(Object.entries(match.players).map(([who, { name, entries }]) => [who, { name, entries: entries.filter((entry) => entry.about || entry.mark || near(entry)) }])),
	};
}

/**
 * @param {object} parts
 * @param {string} parts.what the player's words
 * @param {string} [parts.contact] only if they want an answer
 * @param {string} parts.page where it happened
 * @param {object} parts.about the computer (aboutThisComputer)
 * @param {string[]} [parts.messages] errors and warnings of this visit
 * @param {object} [parts.match] a match report
 * @param {string[]} [parts.names] more soldier names to take out
 */
export function describeProblem({ what, contact = '', page, about, messages = [], match = null, names = [] }) {
	const clean = match ? anonymous(match) : { match: null, names: new Map() };
	const known = new Map(clean.names);
	for (const name of names) {
		const plain = plainName(name);
		if (plain && !known.has(plain)) {
			known.set(plain, 'a player');
		}
	}
	return {
		etjs: 'problem report',
		version: 1,
		what: withoutLinks(what).trim().slice(0, 3000),
		...contact.trim() && { contact: withoutLinks(contact).trim().slice(0, 200) },
		page,
		about,
		messages: messages.slice(-30).map((text) => withoutNames(withoutAddresses(text), known).slice(0, 500)),
		...clean.match && { match: clean.match },
	};
}

/** Small enough to send: a long match loses its beginning. @returns the problem as sent, and packed */
export async function fit(problem, most = MAX_PACKED) {
	let fitting = problem;
	let packed = await pack(JSON.stringify(fitting));
	for (let part = 0.5; problem.match && packed.length > most && part > 0.002; part /= 2) {
		fitting = { ...problem, match: shorter(problem.match, part) };
		packed = await pack(JSON.stringify(fitting));
	}
	if (packed.length > most) {
		const { match, ...rest } = problem;
		fitting = { ...rest, matchLeftOut: 'too large' };
		packed = await pack(JSON.stringify(fitting));
	}
	return { problem: fitting, packed };
}
