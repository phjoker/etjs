// Where players of a room find each other: a few public Nostr relays. They
// pass short messages to whoever is listening on a topic and keep nothing
// (kind 2xxxx is "ephemeral"). Every message goes to all of them, so one
// working relay is enough.

import { openSecret } from './secret.js';
import { createSigner, sha256, toHex } from './schnorr.js';

const KIND = 24284;
const RETRY_MS = 3000;
const MAX_RETRY_MS = 30_000;
const MAX_MESSAGE = 32 * 1024;
const REMEMBER = 500;

/**
 * Listen and talk in a room.
 * @param {object} options
 * @param {string} options.code the room's code
 * @param {string[]} options.relays wss:// addresses
 * @param {(message: object) => void} options.onMessage
 * @param {(connected: number) => void} [options.onRelays] how many relays work right now
 */
export async function meet({ code, relays, onMessage, onRelays = () => {} }) {
	const { topic, seal, open } = await openSecret(code);
	const signer = createSigner(crypto.getRandomValues(new Uint8Array(32)));
	const pubkey = toHex(signer.publicKey);
	const seen = new Set();
	const links = new Map();
	let closed = false;

	const ready = () => [...links.values()].filter((link) => link.ready);

	async function receive(data) {
		if (typeof data !== 'string' || data.length > MAX_MESSAGE) {
			return;
		}
		let event;
		try {
			const message = JSON.parse(data);
			event = message[0] === 'EVENT' ? message[2] : null;
		} catch {
			return;
		}
		if (!event || event.pubkey === pubkey || typeof event.id !== 'string' || typeof event.content !== 'string' || seen.has(event.id)) {
			return;
		}
		seen.add(event.id);
		if (seen.size > REMEMBER) {
			seen.delete(seen.values().next().value);
		}
		const message = await open(event.content);
		if (message && typeof message === 'object' && !closed) {
			onMessage(message);
		}
	}

	function connect(address, wait = RETRY_MS) {
		if (closed) {
			return;
		}
		const socket = new WebSocket(address);
		const link = { socket, ready: false };
		links.set(address, link);
		socket.onopen = () => {
			socket.send(JSON.stringify(['REQ', 'room', { kinds: [KIND], '#t': [topic], limit: 0 }]));
			link.ready = true;
			onRelays(ready().length);
		};
		socket.onmessage = ({ data }) => receive(data);
		socket.onclose = () => {
			const next = link.ready ? RETRY_MS : Math.min(MAX_RETRY_MS, wait * 2);
			link.ready = false;
			if (!closed) {
				onRelays(ready().length);
				setTimeout(connect, next, address, next);
			}
		};
	}
	relays.forEach((address) => connect(address));

	return {
		/** Send to everyone in the room. Nothing is kept: repeat until answered. */
		async send(message) {
			const event = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: KIND, tags: [['t', topic]], content: await seal(message) };
			const id = await sha256(new TextEncoder().encode(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])));
			const text = JSON.stringify(['EVENT', { ...event, id: toHex(id), sig: toHex(await signer.sign(id)) }]);
			for (const { socket } of ready()) {
				socket.send(text);
			}
		},
		close() {
			closed = true;
			for (const { socket } of links.values()) {
				socket.close();
			}
		},
	};
}
