// Relay agent for "etjs host": keeps one WebSocket open to the etjs relay and
// replays each remote player's packets to the game server on this machine.
// The home router only sees an outgoing connection, so no port forwarding.
//
// Frames are those of gateway/src/relay.mjs: [type u8][client id u32 BE][payload],
// type 0 = datagram, 1 = client gone.

import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';

const DATA = 0;
const GONE = 1;
const IDLE_MS = 2 * 60_000;

function frame(type, id, payload = Buffer.alloc(0)) {
	const buf = Buffer.allocUnsafe(5 + payload.length);
	buf[0] = type;
	buf.writeUInt32BE(id, 1);
	payload.copy(buf, 5);
	return buf;
}

/**
 * Connects to the relay and keeps the room open, reconnecting with the same
 * room token when the connection drops.
 * Events: 'room' ({addr}), 'down' (reason), 'error' (message, fatal).
 *
 * @param {object} options
 * @param {string} options.relayUrl e.g. wss://relay.example/ (the /host path is added)
 * @param {number} options.serverPort the local game server's UDP port
 * @param {boolean} [options.listed] ask the relay to list the game on the ET master
 */
export function startRelayAgent({ relayUrl, serverPort, listed = false }) {
	const events = new EventEmitter();
	const sockets = new Map(); // client id -> {udp, idle}
	let token = '';
	let ws = null;
	let stopped = false;
	let retryMs = 1000;

	const dropClient = (id) => {
		const entry = sockets.get(id);
		if (entry) {
			sockets.delete(id);
			clearTimeout(entry.idle);
			entry.udp.close();
		}
	};

	const socketFor = (id) => {
		let entry = sockets.get(id);
		if (!entry) {
			const udp = dgram.createSocket('udp4');
			udp.bind(0, '127.0.0.1');
			udp.on('message', (msg, rinfo) => {
				if (rinfo.port !== serverPort || ws?.readyState !== WebSocket.OPEN) {
					return;
				}
				ws.send(frame(DATA, id, msg));
			});
			udp.on('error', () => dropClient(id));
			entry = { udp, idle: null };
			sockets.set(id, entry);
		}
		clearTimeout(entry.idle);
		entry.idle = setTimeout(() => {
			dropClient(id);
			if (ws?.readyState === WebSocket.OPEN) {
				ws.send(frame(GONE, id));
			}
		}, IDLE_MS);
		entry.idle.unref();
		return entry.udp;
	};

	const connect = () => {
		const url = new URL('host', relayUrl.endsWith('/') ? relayUrl : `${relayUrl}/`);
		url.protocol = url.protocol.replace(/^http/, 'ws');
		if (token) {
			url.searchParams.set('token', token);
		}
		if (listed) {
			url.searchParams.set('public', '1');
		}
		ws = new WebSocket(url);
		ws.binaryType = 'arraybuffer';
		let opened = false;
		ws.addEventListener('message', (event) => {
			if (typeof event.data === 'string') {
				const message = JSON.parse(event.data);
				if (message.type === 'room') {
					opened = true;
					retryMs = 1000;
					token = message.token;
					events.emit('room', { addr: message.addr });
				} else if (message.type === 'error') {
					stopped = true;
					events.emit('error', message.message);
				}
				return;
			}
			const buf = Buffer.from(event.data);
			if (buf.length < 5) {
				return;
			}
			const id = buf.readUInt32BE(1);
			if (buf[0] === GONE) {
				dropClient(id);
			} else if (buf[0] === DATA) {
				socketFor(id).send(buf.subarray(5), serverPort, '127.0.0.1');
			}
		});
		// Node's WebSocket fires only 'error' (no 'close') when the connection
		// is refused, so either one ends this attempt, once
		let ended = false;
		const lost = (event) => {
			if (ended) {
				return;
			}
			ended = true;
			try {
				ws.close();
			} catch {
				// never opened
			}
			for (const id of [...sockets.keys()]) {
				dropClient(id);
			}
			if (stopped) {
				return;
			}
			if (opened) {
				events.emit('down', 'connection to the relay dropped, reconnecting');
			} else if (retryMs >= 16_000) {
				events.emit('down', `relay unreachable (${event.type}), still retrying`);
			}
			setTimeout(connect, retryMs);
			retryMs = Math.min(retryMs * 2, 30_000);
		};
		ws.addEventListener('close', lost);
		ws.addEventListener('error', lost);
	};

	connect();
	events.stop = () => {
		stopped = true;
		ws?.close();
		for (const id of [...sockets.keys()]) {
			dropClient(id);
		}
	};
	return events;
}
