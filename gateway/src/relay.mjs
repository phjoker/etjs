// Relay for "etjs host": lets friends on the internet join a game hosted on a
// home computer, with no port forwarding.
//
// The host's agent (scripts/relay-agent.mjs) opens one WebSocket to /host.
// The relay gives it a room: a public UDP port on this machine.
//   - desktop players send UDP to that port;
//   - browser players connect through the gateway to the same address, and
//     the gateway hands them to the room instead of opening a UDP socket.
// Every player gets a client id; their packets travel over the agent's
// WebSocket, and the agent replays them to the game server on its own machine.
//
// Agent frames (binary): [type u8][client id u32 BE][payload]
//   type 0: datagram, type 1: client gone
// Relay to agent text frames: {"type":"room", "addr", "token"} once the room is
// up; {"type":"error", "message"} before closing.
//
// Limits: rooms per client address and in total, players per room, packets
// per second per player (lower for out-of-band queries), bytes per second per
// room. A room only opens after the agent proves an ET server answers behind it.

import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import { WebSocketServer } from 'ws';

const OOB = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const DATA = 0;
const GONE = 1;
const PROBE_ID = 0;
const PORT_ANNOUNCE = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x70, 0x6f, 0x72, 0x74]); // SOCKFS "port"
const RECLAIM_MS = 2 * 60_000;
const HEARTBEAT_MS = 5 * 60_000;

export function encodeFrame(type, id, payload = Buffer.alloc(0)) {
	const frame = Buffer.allocUnsafe(5 + payload.length);
	frame[0] = type;
	frame.writeUInt32BE(id, 1);
	payload.copy(frame, 5);
	return frame;
}

export function decodeFrame(buf) {
	if (buf.length < 5 || (buf[0] !== DATA && buf[0] !== GONE)) {
		return null;
	}
	return { type: buf[0], id: buf.readUInt32BE(1), payload: buf.subarray(5) };
}

/** Packet budget per player: game packets, and fewer out-of-band queries. */
class PacketLimit {
	constructor(perSecond, oobPerSecond) {
		this.perSecond = perSecond;
		this.oobPerSecond = oobPerSecond;
		this.start = 0;
		this.count = 0;
		this.oob = 0;
	}

	allow(buf) {
		const now = Date.now();
		if (now - this.start >= 1000) {
			this.start = now;
			this.count = 0;
			this.oob = 0;
		}
		if (buf.length >= 4 && buf.readUInt32BE(0) === 0xffffffff && ++this.oob > this.oobPerSecond) {
			return false;
		}
		return ++this.count <= this.perSecond;
	}
}

class Room {
	constructor(relay, { port, token, owner, agent, udp, listed }) {
		this.relay = relay;
		this.port = port;
		this.token = token;
		this.owner = owner;
		this.agent = agent;
		this.udp = udp;
		this.listed = listed;
		this.open = false;
		this.nextId = 1;
		/** @type {Map<number, {send: (buf: Buffer) => void, close: () => void, limit: PacketLimit, key?: string, idle?: NodeJS.Timeout}>} */
		this.clients = new Map();
		/** @type {Map<string, number>} UDP "ip:port" -> client id */
		this.udpIds = new Map();
		this.budgetStart = 0;
		this.budgetBytes = 0;
		this.heartbeat = null;
	}

	get addr() {
		return `${this.relay.publicAddress}:${this.port}`;
	}

	#budget(bytes) {
		const now = Date.now();
		if (now - this.budgetStart >= 1000) {
			this.budgetStart = now;
			this.budgetBytes = 0;
		}
		this.budgetBytes += bytes;
		return this.budgetBytes <= this.relay.roomBytesPerSecond;
	}

	#newId() {
		do {
			this.nextId = (this.nextId % 0xfffffffe) + 1;
		} while (this.clients.has(this.nextId));
		return this.nextId;
	}

	/** Player to server. */
	forward(id, buf) {
		const client = this.clients.get(id);
		if (!this.open || !client || buf.length === 0 || buf.length > this.relay.maxPacketBytes || !client.limit.allow(buf)) {
			return;
		}
		if (!this.#budget(buf.length)) {
			return;
		}
		this.#toAgent(encodeFrame(DATA, id, buf));
	}

	#toAgent(frame) {
		// drop rather than queue when the host's upload can't keep up (UDP semantics)
		if (this.agent.readyState === this.agent.OPEN && this.agent.bufferedAmount < 2_000_000) {
			this.agent.send(frame, { binary: true });
		}
	}

	/** Server to player, from the agent. */
	fromAgent(buf) {
		const frame = decodeFrame(buf);
		if (!frame) {
			return;
		}
		if (frame.id === PROBE_ID) {
			this.probeReply?.(frame.payload);
			return;
		}
		const client = this.clients.get(frame.id);
		if (!client) {
			return;
		}
		if (frame.type === GONE) {
			this.drop(frame.id, false);
			return;
		}
		if (this.#budget(frame.payload.length)) {
			client.send(frame.payload);
		}
	}

	/** A player's datagram arrived on the room's public UDP port. */
	fromUdp(msg, rinfo) {
		const key = `${rinfo.address}:${rinfo.port}`;
		let id = this.udpIds.get(key);
		if (id === undefined) {
			if (!this.open || this.clients.size >= this.relay.maxClientsPerRoom) {
				return;
			}
			id = this.#newId();
			this.udpIds.set(key, id);
			const client = {
				key,
				limit: new PacketLimit(this.relay.maxPacketsPerSecond, this.relay.maxQueriesPerSecond),
				send: (buf) => this.udp.send(buf, rinfo.port, rinfo.address),
				close: () => {},
			};
			this.clients.set(id, client);
		}
		const client = this.clients.get(id);
		clearTimeout(client.idle);
		client.idle = setTimeout(() => this.drop(id, true), this.relay.idleTimeoutMs);
		client.idle.unref();
		this.forward(id, msg);
	}

	/**
	 * A browser player, handed over by the gateway. Returns the player's
	 * handlers, or null when the room is full.
	 * @param {(buf: Buffer) => void} send
	 * @param {() => void} close
	 */
	attach(send, close) {
		if (!this.open || this.clients.size >= this.relay.maxClientsPerRoom) {
			return null;
		}
		const id = this.#newId();
		this.clients.set(id, { send, close, limit: new PacketLimit(this.relay.maxPacketsPerSecond, this.relay.maxQueriesPerSecond) });
		return {
			send: (buf) => this.forward(id, buf),
			close: () => this.drop(id, true),
		};
	}

	drop(id, tellAgent) {
		const client = this.clients.get(id);
		if (!client) {
			return;
		}
		this.clients.delete(id);
		clearTimeout(client.idle);
		if (client.key) {
			this.udpIds.delete(client.key);
		}
		if (tellAgent) {
			this.#toAgent(encodeFrame(GONE, id));
		}
		client.close();
	}

	/** Ask the server behind the agent for its info; resolves with the reply text. */
	probe(timeoutMs) {
		return new Promise((resolve, reject) => {
			const challenge = crypto.randomBytes(6).toString('hex');
			const timer = setTimeout(() => {
				this.probeReply = null;
				reject(new Error('no ET server answered behind the agent'));
			}, timeoutMs);
			this.probeReply = (payload) => {
				const text = payload.toString('latin1');
				if (text.startsWith('\xff\xff\xff\xffinfoResponse') && text.includes(`\\challenge\\${challenge}`)) {
					clearTimeout(timer);
					this.probeReply = null;
					resolve(text);
				}
			};
			this.#toAgent(encodeFrame(DATA, PROBE_ID, Buffer.concat([OOB, Buffer.from(`getinfo ${challenge}`)])));
		});
	}

	startHeartbeats() {
		const beat = () => {
			for (const master of this.relay.masterAddrs) {
				this.udp.send(Buffer.concat([OOB, Buffer.from('heartbeat EnemyTerritory-1\n')]), master.port, master.address);
			}
		};
		beat();
		this.heartbeat = setInterval(beat, HEARTBEAT_MS);
		this.heartbeat.unref();
	}

	close() {
		this.open = false;
		clearInterval(this.heartbeat);
		for (const id of [...this.clients.keys()]) {
			this.drop(id, false);
		}
		const closeSocket = () => {
			try {
				this.udp.close();
			} catch {
				// already closed
			}
		};
		// tell the masters the game is gone, then free the port at once so a
		// new room can take it
		const masters = this.listed ? this.relay.masterAddrs : [];
		let pending = masters.length;
		if (pending === 0) {
			closeSocket();
		}
		for (const master of masters) {
			this.udp.send(Buffer.concat([OOB, Buffer.from('heartbeat ETFlatline-1\n')]), master.port, master.address, () => {
				if (--pending === 0) {
					closeSocket();
				}
			});
		}
	}
}

export class Relay {
	/**
	 * @param {object} options
	 * @param {[number, number]} options.ports public UDP ports for rooms, inclusive range
	 * @param {string} options.publicHost the address players connect to (IPv4 or name)
	 * @param {string[]} [options.masters] "host:port" for rooms that ask to be listed
	 * @param {(req: import('node:http').IncomingMessage) => string} [options.clientAddress]
	 */
	constructor(options) {
		this.ports = options.ports;
		this.publicHost = options.publicHost;
		this.publicAddress = net.isIPv4(options.publicHost) ? options.publicHost : '';
		this.masters = options.masters ?? [];
		this.masterAddrs = [];
		this.clientAddress = options.clientAddress ?? ((req) => req.socket.remoteAddress ?? '');
		this.maxRooms = options.maxRooms ?? 32;
		this.maxRoomsPerClient = options.maxRoomsPerClient ?? 2;
		this.maxClientsPerRoom = options.maxClientsPerRoom ?? 64;
		this.maxPacketBytes = options.maxPacketBytes ?? 4096;
		this.maxPacketsPerSecond = options.maxPacketsPerSecond ?? 300;
		this.maxQueriesPerSecond = options.maxQueriesPerSecond ?? 10;
		// both directions together; a full 32-player game is well under 1 MB/s
		this.roomBytesPerSecond = options.roomBytesPerSecond ?? 4_000_000;
		this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
		this.probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
		this.log = options.log ?? console;
		/** @type {Map<number, Room>} */
		this.rooms = new Map();
		/** @type {Map<number, string>} port -> client address, of rooms whose port is being opened */
		this.opening = new Map();
		/** @type {Map<string, {port: number, until: number}>} token -> port kept for a reconnecting agent */
		this.reserved = new Map();
		this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 * 1024 });
	}

	async start() {
		if (!this.publicAddress) {
			this.publicAddress = (await dns.lookup(this.publicHost, { family: 4 })).address;
		}
		for (const master of this.masters) {
			const [host, port] = master.split(':');
			try {
				this.masterAddrs.push({ address: (await dns.lookup(host, { family: 4 })).address, port: Number(port) });
			} catch (error) {
				this.log.warn(`relay: master ${master}: ${error.message}`);
			}
		}
	}

	/** Whether a gateway target is one of our rooms. */
	room(host, address, port) {
		const room = this.rooms.get(port);
		if (!room?.open) {
			return null;
		}
		return host === this.publicHost || address === this.publicAddress ? room : null;
	}

	/** Handles WebSocket upgrades to /host. Returns false for other URLs. */
	handleUpgrade(req, socket, head) {
		let url;
		try {
			url = new URL(req.url ?? '', 'http://relay');
		} catch {
			return false;
		}
		if (url.pathname !== '/host') {
			return false;
		}
		socket.on('error', () => socket.destroy());
		const reject = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		// agents are programs, not web pages: a page could otherwise open rooms
		// from its visitors' browsers
		if (req.headers.origin) {
			reject('403 Forbidden');
			return true;
		}
		const owner = this.clientAddress(req);
		const owners = [...[...this.rooms.values()].map((r) => r.owner), ...this.opening.values()];
		if (owners.filter((one) => one === owner).length >= this.maxRoomsPerClient || owners.length >= this.maxRooms) {
			reject('429 Too Many Requests');
			return true;
		}
		const token = url.searchParams.get('token') ?? '';
		const listed = url.searchParams.get('public') === '1';
		this.wss.handleUpgrade(req, socket, head, (ws) => {
			this.#openRoom(ws, owner, token, listed).catch((error) => {
				this.log.warn(`relay: room for ${owner} failed: ${error.message}`);
				if (ws.readyState === ws.OPEN) {
					ws.send(JSON.stringify({ type: 'error', message: error.message }));
					ws.close();
				}
			});
		});
		return true;
	}

	#pickPort(token) {
		const now = Date.now();
		for (const [key, entry] of this.reserved) {
			if (entry.until < now) {
				this.reserved.delete(key);
			}
		}
		const kept = this.reserved.get(token);
		if (kept && !this.rooms.has(kept.port) && !this.opening.has(kept.port)) {
			this.reserved.delete(token);
			return kept.port;
		}
		const taken = new Set([...this.rooms.keys(), ...this.opening.keys(), ...[...this.reserved.values()].map((r) => r.port)]);
		for (let port = this.ports[0]; port <= this.ports[1]; port++) {
			if (!taken.has(port)) {
				return port;
			}
		}
		// all ports busy or kept for reconnecting hosts: the oldest keep gives way
		const oldest = [...this.reserved.entries()].sort((a, b) => a[1].until - b[1].until)[0];
		if (oldest) {
			this.reserved.delete(oldest[0]);
			return oldest[1].port;
		}
		throw new Error('no free relay port');
	}

	async #openRoom(ws, owner, token, listed) {
		ws.on('error', () => {}); // from the start: without a listener it would end the server
		const port = this.#pickPort(token);
		const udp = dgram.createSocket('udp4');
		this.opening.set(port, owner);
		try {
			await new Promise((resolve, reject) => {
				udp.once('error', reject);
				udp.bind(port, () => {
					udp.off('error', reject);
					resolve();
				});
			});
		} catch (error) {
			udp.close();
			throw error;
		} finally {
			this.opening.delete(port);
		}
		const room = new Room(this, { port, token: crypto.randomBytes(16).toString('base64url'), owner, agent: ws, udp, listed });
		this.rooms.set(port, room);
		const closeRoom = () => {
			if (this.rooms.get(port) !== room) {
				return;
			}
			this.rooms.delete(port);
			// keep the address for the host to reconnect, if it ever had it
			if (room.open) {
				this.reserved.set(room.token, { port, until: Date.now() + RECLAIM_MS });
			}
			room.close();
			this.log.info?.(`relay: room ${room.addr} closed`);
		};
		ws.on('close', closeRoom);
		ws.on('error', closeRoom);
		ws.on('message', (data, isBinary) => {
			if (isBinary) {
				room.fromAgent(Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]));
			}
		});
		udp.on('message', (msg, rinfo) => room.fromUdp(msg, rinfo));
		udp.on('error', (error) => this.log.warn(`relay: udp ${port}: ${error.message}`));

		if (ws.readyState !== ws.OPEN) {
			closeRoom(); // gone before we listened
			return;
		}
		try {
			await room.probe(this.probeTimeoutMs);
		} catch (error) {
			closeRoom();
			throw error;
		}
		if (ws.readyState !== ws.OPEN) {
			return;
		}
		room.open = true;
		if (listed) {
			room.startHeartbeats();
		}
		ws.send(JSON.stringify({ type: 'room', addr: room.addr, token: room.token }));
		this.log.info?.(`relay: room ${room.addr} open for ${owner}${listed ? ' (listed)' : ''}`);
	}

	close() {
		for (const room of this.rooms.values()) {
			room.agent.terminate();
			room.close();
		}
		this.rooms.clear();
		this.wss.close();
	}
}

export { PORT_ANNOUNCE };
