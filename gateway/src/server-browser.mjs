// Live server list for the website: polls every server the master lists with
// `getstatus` and keeps a summary (name, map, players, mod, compatibility).

import dgram from 'node:dgram';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const OOB = Buffer.from([0xff, 0xff, 0xff, 0xff]);

const MAX_FIELD = 128;
const MAX_PLAYERS = 128;
const MAX_REPORTS = 5000;

/** Parses `\key\value\key\value` info strings. Keys are lower-cased, values capped. */
export function parseInfoString(text) {
	const parts = text.split('\\');
	const info = Object.create(null);
	for (let i = 1; i + 1 < parts.length; i += 2) {
		info[parts[i].toLowerCase().slice(0, MAX_FIELD)] = parts[i + 1].slice(0, MAX_FIELD);
	}
	return info;
}

const toInt = (value, max) => {
	const n = Number.parseInt(value, 10);
	return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : 0;
};

/** Parses a statusResponse packet into server info and players. */
export function parseStatusResponse(packet) {
	const text = packet.toString('latin1', 4);
	if (!text.startsWith('statusResponse')) {
		return null;
	}
	const lines = text.split('\n');
	const info = parseInfoString(lines[1] ?? '');
	const players = [];
	for (const line of lines.slice(2, 2 + MAX_PLAYERS)) {
		const match = /^(-?\d{1,9})\s+(\d{1,5})\s+"(.{0,64})"$/.exec(line.trim());
		if (match) {
			players.push({ score: Number(match[1]), ping: Number(match[2]), name: match[3] });
		}
	}
	return { info, players };
}

export class ServerBrowser {
	/**
	 * @param {object} options
	 * @param {import('./gateway.mjs').MasterList} options.masterList
	 * @param {string|string[]} options.version mod versions the browser client supports, e.g. "v2.86.2"
	 * @param {string} [options.reportsFile] keeps reported servers across restarts
	 */
	constructor({ masterList, version, reportsFile = '', refreshMs = 60_000, log = console }) {
		this.masterList = masterList;
		// versions we ship game code for: the first is the engine's own
		this.versions = [].concat(version);
		this.version = this.versions[0];
		this.refreshMs = refreshMs;
		this.log = log;
		this.servers = [];
		this.updated = 0;
		this.timer = null;
		/** @type {Map<string, {pak: string, reason: string, until: number}>} servers found incompatible on connect */
		this.flagged = new Map();
		this.reportsFile = reportsFile;
		this.saving = Promise.resolve();
		this.json = JSON.stringify(this.toJSON());
		this.firstList = new Promise((resolve) => {
			this.resolveFirstList = resolve;
		});
	}

	/**
	 * Resolves once there is a list to show, or after timeoutMs: lets the
	 * first page views after a start wait briefly instead of seeing nothing.
	 */
	ready(timeoutMs = 5000) {
		if (this.updated) {
			return Promise.resolve();
		}
		return Promise.race([this.firstList, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
	}

	start() {
		if (this.timer) {
			return;
		}
		const tick = () => this.refresh().catch((error) => this.log.warn(`server browser: ${error.message}`));
		tick();
		this.timer = setInterval(tick, this.refreshMs);
		this.timer.unref();
	}

	stop() {
		clearInterval(this.timer);
	}

	summary(addr, { info, players }) {
		const game = info.gamename ?? '';
		const version = info.mod_version ?? '';
		// bots report ping 0
		const humans = players.filter((p) => p.ping > 0).length;
		const password = info.g_needpass === '1';
		return {
			addr,
			name: info.sv_hostname || addr,
			map: (info.mapname ?? '').slice(0, 64),
			players: players.length,
			humans,
			bots: players.length - humans,
			max: toInt(info.sv_maxclients, 128),
			game,
			version,
			password,
			// Servers that ship their own cgame/ui paks are only detected on
			// connect; players' clients report them (flag()).
			compatible: game === 'legacy' && this.versions.includes(version) && !password && !this.isFlagged(addr),
			...(this.isFlagged(addr) ? { reason: this.flagged.get(addr).reason } : {}),
		};
	}

	isFlagged(addr) {
		const entry = this.flagged.get(addr);
		if (entry && entry.until < Date.now()) {
			this.flagged.delete(addr);
			return false;
		}
		return Boolean(entry);
	}

	/**
	 * Mark a server as not browser compatible for a day (it may change its
	 * setup), and update the list right away.
	 * @param {string} pak the pack with game code we can't run, e.g. "legacy_v2.86.2_goldstars_v1.1.2"
	 */
	flag(addr, pak, ttlMs = 24 * 60 * 60_000) {
		if (this.flagged.size >= MAX_REPORTS && !this.flagged.has(addr)) {
			return;
		}
		const reason = `modified game code (${pak}.pk3)`;
		this.flagged.set(addr, { pak, reason, until: Date.now() + ttlMs });
		this.#saveReports();
		const server = this.servers.find((s) => s.addr === addr);
		if (server) {
			server.compatible = false;
			server.reason = reason;
			this.updated = Date.now();
			this.json = JSON.stringify(this.toJSON());
		}
	}

	/** Read the reports of earlier runs. Call before start(). */
	async loadReports() {
		if (!this.reportsFile) {
			return;
		}
		let saved;
		try {
			saved = JSON.parse(await fs.readFile(this.reportsFile, 'utf8'));
		} catch (error) {
			if (error.code !== 'ENOENT') {
				this.log.warn(`server reports: ${error.message}`);
			}
			return;
		}
		// game code for these was added since the report
		const supported = new Set(this.versions.map((version) => `legacy_${version}`));
		const now = Date.now();
		for (const [addr, entry] of Object.entries(saved ?? {}).slice(0, MAX_REPORTS)) {
			const { pak, until } = entry ?? {};
			if (typeof pak === 'string' && typeof until === 'number' && until > now && !supported.has(pak)) {
				this.flagged.set(addr, { pak, reason: `modified game code (${pak}.pk3)`, until });
			}
		}
	}

	/** Write the reports, one write at a time; a failure only costs the memory across restarts. */
	#saveReports() {
		if (!this.reportsFile) {
			return;
		}
		this.saving = this.saving.then(async () => {
			const now = Date.now();
			const current = [...this.flagged].filter(([, entry]) => entry.until > now)
				.map(([addr, { pak, until }]) => [addr, { pak, until }]);
			const temporary = `${this.reportsFile}.tmp`;
			await fs.mkdir(path.dirname(this.reportsFile), { recursive: true });
			await fs.writeFile(temporary, JSON.stringify(Object.fromEntries(current)));
			await fs.rename(temporary, this.reportsFile);
		}).catch((error) => this.log.warn(`server reports: ${error.message}`));
	}

	async refresh() {
		const addresses = [...this.masterList.servers];
		if (addresses.length === 0) {
			return;
		}
		const queried = new Set(addresses);
		const sock = dgram.createSocket('udp4');
		const found = new Map();
		sock.on('error', (error) => this.log.warn(`server browser socket: ${error.message}`));
		sock.on('message', (msg, rinfo) => {
			const addr = `${rinfo.address}:${rinfo.port}`;
			// only servers we asked, once each
			if (!queried.has(addr) || found.has(addr)) {
				return;
			}
			const status = parseStatusResponse(msg);
			if (status) {
				found.set(addr, this.summary(addr, status));
			}
		});
		await new Promise((resolve) => sock.bind(0, resolve));
		try {
			const request = Buffer.concat([OOB, Buffer.from('getstatus')]);
			for (const [index, addr] of addresses.entries()) {
				const [ip, port] = addr.split(':');
				sock.send(request, Number(port), ip);
				// pace the burst so replies aren't dropped by socket buffers
				if (index % 64 === 63) {
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			}
			// right after a start there is no list yet: show the servers that
			// answered within a second, then the full list
			if (!this.updated) {
				await new Promise((resolve) => setTimeout(resolve, 1000));
				if (found.size) {
					this.#publish(found);
				}
				await new Promise((resolve) => setTimeout(resolve, 2000));
			} else {
				await new Promise((resolve) => setTimeout(resolve, 3000));
			}
		} finally {
			sock.close();
		}
		this.#publish(found);
	}

	#publish(found) {
		this.servers = [...found.values()]
			.sort((a, b) => Number(b.compatible) - Number(a.compatible) || b.humans - a.humans || b.players - a.players);
		this.updated = Date.now();
		this.json = JSON.stringify(this.toJSON());
		this.resolveFirstList();
	}

	toJSON() {
		const totals = this.servers.reduce(
			(acc, s) => ({ servers: acc.servers + 1, players: acc.players + s.humans, compatible: acc.compatible + Number(s.compatible) }),
			{ servers: 0, players: 0, compatible: 0 },
		);
		return { updated: this.updated, version: this.version, totals, servers: this.servers };
	}
}
