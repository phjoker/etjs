// A mailbox for problem reports without a server or accounts. A report is
// encrypted in the player's browser so that only the holder of the private key
// can read it, and left at the public relays that also connect the rooms
// (meeting.js). scripts/problem-reports.mjs collects them.
//
// Every report gets keys of its own, so nothing ties two of them together or
// to a player. A relay sees the encrypted text, its rough size and, like every
// server, the sender's internet address.
//
// Encryption: ECDH on P-256 with a throwaway key, HKDF-SHA-256, AES-256-GCM.

import { publicKey as signingKey, sha256, sign, toHex } from './schnorr.js';

const KIND = 4284; // 1000 to 9999: relays keep these, unlike the messages of rooms
const VERSION = 1;
const POINT = 65; // bytes of a public key
const TAG = 16;
const PAGE = 100;
const STEP = 1024; // sizes are rounded up to this
/** Bytes a report may have after compression: many relays refuse messages over 64 KB. */
export const MAX_PACKED = 40 * 1024;
const MAX_UNPACKED = 8 * 1024 * 1024;
export const KEPT_DAYS = 60;

const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const encoder = new TextEncoder();
const toBase64 = (bytes) => {
	let text = '';
	for (const byte of bytes) {
		text += String.fromCharCode(byte);
	}
	return btoa(text);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function through(stream, bytes, most = Infinity) {
	const parts = [];
	let size = 0;
	for (let reader = new Blob([bytes]).stream().pipeThrough(stream).getReader(); ;) {
		const { done, value } = await reader.read();
		if (done) {
			return new Uint8Array(await new Blob(parts).arrayBuffer());
		}
		size += value.length;
		if (size > most) {
			await reader.cancel();
			throw new Error('too large');
		}
		parts.push(value);
	}
}

/** Text, as small as this browser can make it. The first byte says how. */
export async function pack(text) {
	const bytes = encoder.encode(text);
	const small = 'CompressionStream' in globalThis ? await through(new CompressionStream('gzip'), bytes) : null;
	const data = small ?? bytes;
	const packed = new Uint8Array(1 + data.length);
	packed[0] = small ? 1 : 0;
	packed.set(data, 1);
	return packed;
}

async function unpack(packed) {
	const data = packed.subarray(1);
	return new TextDecoder().decode(packed[0] === 1 ? await through(new DecompressionStream('gzip'), data, MAX_UNPACKED) : data);
}

async function sharedKey(privateKey, publicKey, point) {
	const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
	const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: point, info: encoder.encode('etjs problem report') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// each key encrypts one message only, so the iv needn't change
const cipher = (point) => ({ name: 'AES-GCM', iv: new Uint8Array(12), additionalData: point });

/** Encrypt packed bytes for the holder of the private key. */
export async function seal(packed, address) {
	if (packed.length > MAX_PACKED) {
		throw new Error('The report is too large.');
	}
	const theirs = await crypto.subtle.importKey('raw', fromBase64(address), CURVE, false, []);
	const mine = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
	const point = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
	const padded = new Uint8Array(Math.ceil((4 + packed.length) / STEP) * STEP);
	new DataView(padded.buffer).setUint32(0, packed.length);
	padded.set(packed, 4);
	const data = new Uint8Array(await crypto.subtle.encrypt(cipher(point), await sharedKey(mine.privateKey, theirs, point), padded));
	const sealed = new Uint8Array(1 + POINT + data.length);
	sealed[0] = VERSION;
	sealed.set(point, 1);
	sealed.set(data, 1 + POINT);
	return toBase64(sealed);
}

/** The text of a sealed report, or null if it isn't one for this key. */
export async function unseal(content, privateKey) {
	try {
		const sealed = fromBase64(content);
		if (sealed[0] !== VERSION || sealed.length < 1 + POINT + TAG + STEP) {
			return null;
		}
		const point = sealed.slice(1, 1 + POINT);
		const theirs = await crypto.subtle.importKey('raw', point, CURVE, false, []);
		const padded = new Uint8Array(await crypto.subtle.decrypt(cipher(point), await sharedKey(privateKey, theirs, point), sealed.subarray(1 + POINT)));
		return await unpack(padded.subarray(4, 4 + new DataView(padded.buffer).getUint32(0)));
	} catch {
		return null;
	}
}

/** A new pair: the address goes into config.js, the private key stays at home. */
export async function newMailbox() {
	const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
	return {
		address: toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
		privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
	};
}
export const openMailbox = (privateKey) => crypto.subtle.importKey('jwk', privateKey, CURVE, false, ['deriveBits']);

/** What reports for this address are filed under at the relays. */
export const topicOf = async (address) => toHex(await sha256(encoder.encode(`etjs reports ${address}`)));

/**
 * Leave a sealed report at the relays.
 * @param {(kept: number) => void} [options.onKept] each time one more relay has it
 * @returns {Promise<{ kept: string[], refused: string[] }>} once each has answered, or didn't in time
 */
export async function post({ address, relays, content, onKept = () => {}, timeout = 10_000 }) {
	const secret = crypto.getRandomValues(new Uint8Array(32));
	const now = Math.floor(Date.now() / 1000);
	const event = {
		pubkey: toHex(signingKey(secret)),
		created_at: now,
		kind: KIND,
		tags: [['t', await topicOf(address)], ['expiration', String(now + KEPT_DAYS * 86_400)]],
		content,
	};
	const hash = await sha256(encoder.encode(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])));
	const id = toHex(hash);
	const text = JSON.stringify(['EVENT', { ...event, id, sig: toHex(await sign(hash, secret)) }]);
	const kept = [];
	const refused = [];
	await Promise.all(relays.map((relay) => new Promise((resolve) => {
		const socket = new WebSocket(relay);
		const end = (ok, why = '') => {
			clearTimeout(timer);
			socket.onclose = null;
			socket.close();
			if (ok) {
				kept.push(relay);
				onKept(kept.length);
			} else {
				refused.push(`${relay}: ${String(why).slice(0, 100)}`);
			}
			resolve();
		};
		const timer = setTimeout(end, timeout, false, 'no answer');
		socket.onopen = () => socket.send(text);
		socket.onclose = () => end(false, 'no connection');
		socket.onmessage = ({ data }) => {
			let answer;
			try {
				answer = JSON.parse(data);
			} catch {
				return;
			}
			if (Array.isArray(answer) && answer[0] === 'OK' && answer[1] === id) {
				end(answer[2] === true, answer[3]);
			}
		};
	})));
	return { kept, refused };
}

/** Everything one relay has for this address, newest first: [{ id, time, content }]. */
export function fetchFrom({ relay, topic, since = 0, most = 2000, timeout = 15_000 }) {
	return new Promise((resolve, reject) => {
		const found = new Map();
		const socket = new WebSocket(relay);
		const end = (error) => {
			clearTimeout(timer);
			socket.onclose = null;
			socket.close();
			error ? reject(new Error(error)) : resolve([...found.values()]);
		};
		const timer = setTimeout(end, timeout, 'no answer');
		let before = 0;
		const ask = (until) => {
			before = found.size;
			socket.send(JSON.stringify(['REQ', 'mail', { kinds: [KIND], '#t': [topic], since, limit: PAGE, ...until && { until } }]));
		};
		socket.onopen = () => ask();
		socket.onclose = () => end('no connection');
		socket.onmessage = ({ data }) => {
			let message;
			try {
				message = JSON.parse(data);
			} catch {
				return;
			}
			const [type, , event] = Array.isArray(message) ? message : [];
			if (type === 'EVENT' && /^[0-9a-f]{64}$/.test(event?.id) && Number.isSafeInteger(event.created_at) && typeof event.content === 'string') {
				found.set(event.id, { id: event.id, time: event.created_at, content: event.content });
			} else if (type === 'EOSE') {
				// a relay sends a page at a time: ask for older ones until none are new
				if (found.size > before && found.size < most) {
					ask(Math.min(...[...found.values()].map(({ time }) => time)));
				} else {
					end();
				}
			} else if (type === 'CLOSED') {
				end('refused');
			}
		};
	});
}
