// WebSocket-to-UDP gateway for browser Enemy Territory clients.
//
// The WebAssembly client uses Emscripten's SOCKFS, which sends each UDP
// datagram as one binary WebSocket message. The browser opens one WebSocket per
// UDP destination at  /udp/<host>/<port>; the gateway relays the datagrams to
// that game server over a dedicated UDP socket, so every browser player is a
// distinct client address to the server.
//
// To avoid becoming an open UDP relay, destinations must pass a policy:
//   "master": ET master servers and game servers they list (default)
//   "any":    any public address (still blocks private ranges unless allowed)
// Only pages from allowed origins may open relays, and every client is limited
// in sockets, packet size and packet rate.

import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import { WebSocketServer } from 'ws';

const OOB = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const PORT_ANNOUNCE = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x70, 0x6f, 0x72, 0x74]); // ....port
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*$/i;
const MAX_LISTED_SERVERS = 8192;

export const DEFAULT_MASTERS = ['master.etlegacy.com:27950'];

/**
 * True for addresses that must not be reachable from the public internet:
 * this-network, private, loopback, CGNAT, link-local, IETF/test/benchmark
 * ranges, multicast and reserved. Anything that isn't a valid IPv4 counts too.
 */
export function isPrivateIPv4(ip) {
	if (!net.isIPv4(ip)) {
		return true;
	}
	const [a, b, c] = ip.split('.').map(Number);
	return a === 0 || a === 10 || a === 127 || a >= 224
		|| (a === 100 && b >= 64 && b <= 127)
		|| (a === 169 && b === 254)
		|| (a === 172 && b >= 16 && b <= 31)
		|| (a === 192 && b === 0 && (c === 0 || c === 2))
		|| (a === 192 && b === 168)
		|| (a === 198 && (b === 18 || b === 19))
		|| (a === 198 && b === 51 && c === 100)
		|| (a === 203 && b === 0 && c === 113);
}

/** Parse "/udp/<host>/<port>" into { host, port }, or return null. Never throws. */
export function parseTarget(url) {
	let pathname;
	let host;
	try {
		pathname = new URL(url, 'http://gateway').pathname;
		const m = /^\/udp\/([^/]{1,253})\/(\d{1,5})\/?$/.exec(pathname);
		if (!m) {
			return null;
		}
		host = decodeURIComponent(m[1]).toLowerCase();
		const port = Number(m[2]);
		if (port < 1 || port > 65535 || (!net.isIPv4(host) && !HOST_RE.test(host))) {
			return null;
		}
		return { host, port };
	} catch {
		return null; // malformed URL or percent-encoding
	}
}

/**
 * Parse a master server "getserversResponse" packet.
 * @returns {{servers: string[], ended: boolean}} "ip:port" strings, and
 *          whether this packet ends the master's list (\EOT)
 */
export function parseServerListPacket(packet) {
	const header = Buffer.concat([OOB, Buffer.from('getserversResponse')]);
	const servers = [];
	if (packet.length < header.length || !packet.subarray(0, header.length).equals(header)) {
		return { servers, ended: false };
	}
	const body = packet.subarray(header.length);
	for (let i = 0; i + 4 <= body.length;) {
		if (body[i] !== 0x5c) { // '\'
			i++;
			continue;
		}
		// the end marker is \EOT, then up to three zero bytes, ending the packet
		// (master.etlegacy.com sends \EOT\0); a server at 69.79.84.x also
		// starts with \EOT but has a real port
		if (body.subarray(i + 1, i + 4).toString('latin1') === 'EOT'
		    && body.length - (i + 4) <= 3 && body.subarray(i + 4).every((b) => b === 0)) {
			return { servers, ended: true };
		}
		if (i + 7 > body.length) {
			break;
		}
		const port = body.readUInt16BE(i + 5);
		if (port > 0) {
			servers.push(`${body[i + 1]}.${body[i + 2]}.${body[i + 3]}.${body[i + 4]}:${port}`);
		}
		i += 7;
	}
	return { servers, ended: false };
}

/** Parse a master server "getserversResponse" packet into "ip:port" strings. */
export function parseServerList(packet) {
	return parseServerListPacket(packet).servers;
}

/**
 * One client, one address: an IPv4 address written as IPv6 is the same client,
 * and of a real IPv6 address only the first half counts. Every home gets 2^64
 * of them, so limits per whole address would limit nobody.
 */
export function clientKey(address) {
	const ip = String(address).split('%')[0].toLowerCase();
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
	if (mapped || !net.isIPv6(ip)) {
		return mapped ? mapped[1] : ip;
	}
	const [head, tail] = ip.split('::').map((part) => part.split(':').filter(Boolean));
	const missing = tail ? 8 - head.length - tail.length - (ip.includes('.') ? 1 : 0) : 0;
	const groups = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail ?? []];
	return `${groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * The client's address for limits and logs (see clientKey). Behind a reverse proxy, pass
 * trustProxy so the first X-Forwarded-For entry is used (only safe when the
 * proxy overwrites that header).
 */
export function clientAddressOf(req, trustProxy = false) {
	if (trustProxy) {
		const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
		if (net.isIP(forwarded)) {
			return clientKey(forwarded);
		}
	}
	return clientKey(req.socket.remoteAddress ?? '');
}

/** Keeps the set of game servers currently listed by the master servers. */
export class MasterList {
	constructor({ masters = DEFAULT_MASTERS, protocol = 84, refreshMs = 5 * 60_000, log = console } = {}) {
		this.masters = masters;
		this.protocol = protocol;
		this.refreshMs = refreshMs;
		this.log = log;
		this.servers = new Set();
		this.masterAddrs = new Set();
		this.timer = null;
		this.refreshing = null;
	}

	async start() {
		if (this.timer) {
			return;
		}
		this.timer = setInterval(() => this.refresh().catch((error) => this.log.warn(`master list: ${error.message}`)), this.refreshMs);
		this.timer.unref();
		await this.refresh();
	}

	stop() {
		clearInterval(this.timer);
		this.timer = null;
	}

	has(ip, port) {
		const key = `${ip}:${port}`;
		return this.servers.has(key) || this.masterAddrs.has(key);
	}

	/** Refreshes the list; concurrent calls share one query. */
	refresh() {
		this.refreshing ??= this.#query().finally(() => {
			this.refreshing = null;
		});
		return this.refreshing;
	}

	async #query() {
		const sock = dgram.createSocket('udp4');
		const found = new Set();
		const masterAddrs = new Set();
		// masters that sent their last packet (marked \EOT): once all have,
		// stop waiting (a short grace catches packets that arrive out of order)
		const finished = new Set();
		let allFinished;
		const done = new Promise((resolve) => {
			allFinished = resolve;
		});
		sock.on('error', (error) => this.log.warn(`master list socket: ${error.message}`));
		sock.on('message', (msg, rinfo) => {
			// only the masters we asked may answer (UDP source addresses are easy to fake,
			// but this stops stray and off-path packets)
			const from = `${rinfo.address}:${rinfo.port}`;
			if (!masterAddrs.has(from)) {
				return;
			}
			const { servers, ended } = parseServerListPacket(msg);
			for (const server of servers) {
				if (found.size < MAX_LISTED_SERVERS && !isPrivateIPv4(server.split(':')[0])) {
					found.add(server);
				}
			}
			if (ended) {
				finished.add(from);
				if (finished.size === masterAddrs.size) {
					setTimeout(allFinished, 100);
				}
			}
		});
		await new Promise((resolve) => sock.bind(0, resolve));
		try {
			for (const master of this.masters) {
				const [host, port] = master.split(':');
				try {
					const { address } = await dns.lookup(host, { family: 4 });
					masterAddrs.add(`${address}:${Number(port)}`);
					sock.send(Buffer.concat([OOB, Buffer.from(`getservers ${this.protocol} empty full`)]), Number(port), address);
				} catch (error) {
					this.log.warn(`master ${master}: ${error.message}`);
				}
			}
			let timer;
			await Promise.race([done, new Promise((resolve) => {
				timer = setTimeout(resolve, 2500);
			})]);
			clearTimeout(timer);
		} finally {
			sock.close();
		}
		if (masterAddrs.size > 0) {
			this.masterAddrs = masterAddrs;
		}
		if (found.size > 0) {
			this.servers = found;
		}
		this.log.info(`master list: ${this.servers.size} servers`);
	}
}

export class Gateway {
	/**
	 * @param {object} options
	 * @param {'master'|'any'} [options.policy]
	 * @param {boolean} [options.allowPrivate] allow private/loopback targets (local testing)
	 * @param {MasterList} [options.masterList]
	 * @param {(origin: string, req: import('node:http').IncomingMessage) => boolean} [options.allowOrigin]
	 *        default: the page must come from the same host as the gateway
	 * @param {number} [options.maxSocketsPerClient]
	 * @param {number} [options.maxSockets] for all clients together
	 * @param {number} [options.maxPacketBytes] largest datagram a client may send
	 * @param {number} [options.maxPacketsPerSecond] per socket, client to server
	 * @param {number} [options.idleTimeoutMs]
	 * @param {(req: import('node:http').IncomingMessage) => string} [options.clientAddress]
	 */
	constructor(options = {}) {
		this.policy = options.policy ?? 'master';
		if (this.policy !== 'master' && this.policy !== 'any') {
			throw new Error(`unknown gateway policy "${this.policy}"`);
		}
		this.allowPrivate = options.allowPrivate ?? false;
		this.masterList = options.masterList ?? null;
		/** @type {Set<string>} "ip:port" always allowed, even private (the "etjs host" server) */
		this.hostedServers = new Set(options.hostedServers ?? []);
		/** @type {import('./relay.mjs').Relay | null} rooms of hosted games */
		this.relay = options.relay ?? null;
		this.allowOrigin = options.allowOrigin ?? sameHostOrigin;
		this.maxSocketsPerClient = options.maxSocketsPerClient ?? 16;
		this.maxSockets = options.maxSockets ?? 4096;
		// ET client packets are at most MAX_PACKETLEN (1400) bytes
		this.maxPacketBytes = options.maxPacketBytes ?? 4096;
		// a client sends at most cl_maxpackets (125) per second
		this.maxPacketsPerSecond = options.maxPacketsPerSecond ?? 300;
		this.idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
		this.clientAddress = options.clientAddress ?? ((req) => clientAddressOf(req));
		this.log = options.log ?? console;
		this.perClient = new Map();
		this.total = 0;
		/** @type {Map<string, number>} "client|ip:port" -> last relay start */
		this.recent = new Map();
		this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: this.maxPacketBytes });
	}

	/** Resolve a target and check it against the policy. Returns the IPv4 address or throws. */
	async authorize(target) {
		const address = net.isIPv4(target.host) ? target.host : (await dns.lookup(target.host, { family: 4 })).address;
		if (this.hostedServers.has(`${address}:${target.port}`) || this.relay?.room(target.host, address, target.port)) {
			return address;
		}
		const isPrivate = isPrivateIPv4(address);
		if (isPrivate && !this.allowPrivate) {
			throw new Error('private address');
		}
		if (this.policy === 'master' && !isPrivate && !this.masterList?.has(address, target.port)) {
			throw new Error('not a listed ET server');
		}
		return address;
	}

	#reserve(client) {
		const count = this.perClient.get(client) ?? 0;
		if (count >= this.maxSocketsPerClient || this.total >= this.maxSockets) {
			return false;
		}
		this.perClient.set(client, count + 1);
		this.total++;
		return true;
	}

	#release(client) {
		const left = (this.perClient.get(client) ?? 1) - 1;
		if (left > 0) {
			this.perClient.set(client, left);
		} else {
			this.perClient.delete(client);
		}
		this.total = Math.max(0, this.total - 1);
	}

	/** Attach to an http server's 'upgrade' event. Returns false if the URL is not ours. */
	handleUpgrade(req, socket, head) {
		const target = parseTarget(req.url ?? '');
		if (!target) {
			return false;
		}
		// the raw socket has no error handler until ws takes it over
		socket.on('error', () => socket.destroy());
		const reject = (status) => {
			if (!socket.destroyed) {
				socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
			}
		};
		const origin = String(req.headers.origin ?? '');
		if (!this.allowOrigin(origin, req)) {
			reject('403 Forbidden');
			return true;
		}
		const client = this.clientAddress(req);
		// reserve before the async policy check, so parallel upgrades can't exceed the limit
		if (!this.#reserve(client)) {
			reject('429 Too Many Requests');
			return true;
		}
		this.authorize(target).then((address) => {
			let relayed = false;
			if (!socket.destroyed) {
				this.wss.handleUpgrade(req, socket, head, (ws) => {
					relayed = true;
					this.#relay(ws, client, target, address);
				});
			}
			if (!relayed) {
				this.#release(client); // gone, or not a proper WebSocket request: ws has answered it
			}
		}, (error) => {
			this.#release(client);
			this.log.warn(`gateway: refused ${client} -> ${target.host}:${target.port} (${error.message})`);
			reject('403 Forbidden');
		});
		return true;
	}

	/**
	 * Whether this client relayed to that server recently. Used to accept
	 * "this server isn't browser compatible" reports only from players who
	 * actually tried it.
	 */
	playedRecently(client, addr, withinMs = 15 * 60_000) {
		const at = this.recent.get(`${client}|${addr}`);
		return at !== undefined && Date.now() - at <= withinMs;
	}

	#remember(client, addr) {
		const now = Date.now();
		this.recent.set(`${client}|${addr}`, now);
		if (this.recent.size > 10_000) {
			for (const [key, at] of this.recent) {
				if (now - at > 15 * 60_000) {
					this.recent.delete(key);
				}
			}
		}
	}

	#relay(ws, client, target, address) {
		ws.on('error', () => {}); // also while closing: without a listener it would end the server
		this.#remember(client, `${address}:${target.port}`);
		const room = this.relay?.room(target.host, address, target.port) ?? null;
		const udp = room ? null : dgram.createSocket('udp4');
		let toServer;
		let closed = false;
		let first = true;
		let windowStart = Date.now();
		let windowPackets = 0;
		let idle;

		const close = () => {
			if (closed) {
				return;
			}
			closed = true;
			clearTimeout(idle);
			this.#release(client);
			try {
				udp?.close();
			} catch {
				// already closed
			}
			roomHandle?.close();
			if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
				ws.close();
			}
		};
		const touch = () => {
			clearTimeout(idle);
			idle = setTimeout(close, this.idleTimeoutMs);
			idle.unref();
		};

		const toBrowser = (msg) => {
			touch();
			// drop instead of queueing when the browser can't keep up (UDP semantics)
			if (ws.readyState === ws.OPEN && ws.bufferedAmount < 1_000_000) {
				ws.send(msg, { binary: true });
			}
		};
		let roomHandle = null;
		if (room) {
			// a hosted game behind the relay: no UDP socket, the room carries it
			roomHandle = room.attach((msg) => !closed && toBrowser(msg), () => close());
			if (!roomHandle) {
				close();
				return;
			}
			toServer = (buf) => roomHandle.send(buf);
		} else {
			udp.on('message', (msg, rinfo) => {
				if (closed || rinfo.address !== address || rinfo.port !== target.port) {
					return; // only the target may answer
				}
				toBrowser(msg);
			});
			udp.on('error', (error) => {
				this.log.warn(`gateway: udp ${client} -> ${address}:${target.port}: ${error.message}`);
				close();
			});
			toServer = (buf) => udp.send(buf, target.port, address, (error) => {
				if (error) {
					close();
				}
			});
		}

		ws.on('message', (data, isBinary) => {
			if (closed || !isBinary) {
				return;
			}
			const buf = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
			// SOCKFS announces its local port in the first message; it is not game traffic.
			if (first) {
				first = false;
				if (buf.length === 10 && buf.subarray(0, 8).equals(PORT_ANNOUNCE)) {
					return;
				}
			}
			const now = Date.now();
			if (now - windowStart >= 1000) {
				windowStart = now;
				windowPackets = 0;
			}
			if (++windowPackets > this.maxPacketsPerSecond || buf.length === 0) {
				return;
			}
			touch();
			toServer(buf);
		});
		ws.on('close', close);
		ws.on('error', close);
		touch();
	}

	close() {
		for (const ws of this.wss.clients) {
			ws.terminate();
		}
		this.wss.close();
		this.masterList?.stop();
	}
}

/** Default origin check: the page and the gateway are served from the same host. */
export function sameHostOrigin(origin, req) {
	if (!origin) {
		return false; // browsers always send Origin on WebSocket requests
	}
	try {
		return new URL(origin).host === String(req.headers.host ?? '');
	} catch {
		return false;
	}
}
