// A room's code is its only secret. It sits after the # of the room link, so
// browsers never send it to a web server. The relays that pass connection
// details between players only see a hash of it and encrypted text.

import { sha256, toHex } from './schnorr.js';

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'; // nothing that looks alike
const LENGTH = 16; // about 79 bits

export function newCode() {
	let code = '';
	while (code.length < LENGTH) {
		const [byte] = crypto.getRandomValues(new Uint8Array(1));
		if (byte < 248) { // 8 * 31: every letter equally likely
			code += ALPHABET[byte % ALPHABET.length];
		}
	}
	return code;
}

/** The code in a room link's hash, or '' if there is none. */
export function codeFromHash(hash) {
	const code = String(hash).replace(/^#/, '').toLowerCase();
	return code.length === LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : '';
}

const encoder = new TextEncoder();

/** What a room code gives you: where to meet, and a way to read and write there. */
export async function openSecret(code) {
	const topic = toHex(await sha256(encoder.encode(`etjs room topic ${code}`)));
	const key = await crypto.subtle.importKey('raw', await sha256(encoder.encode(`etjs room key ${code}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
	// Anyone can watch the relays and send a message once more. Each is sealed
	// with its own iv, so one that was read before is a copy.
	const used = new Set();
	return {
		topic,
		async seal(message) {
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(message))));
			return btoa(String.fromCharCode(...iv, ...data));
		},
		/** The message, or null if it wasn't written with this room's code or was read before. */
		async open(text) {
			try {
				const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
				const iv = bytes.subarray(0, 12);
				const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, bytes.subarray(12));
				if (used.has(toHex(iv))) {
					return null;
				}
				used.add(toHex(iv));
				return JSON.parse(new TextDecoder().decode(data));
			} catch {
				return null;
			}
		},
	};
}
