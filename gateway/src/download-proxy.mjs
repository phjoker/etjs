// HTTP download proxy for ET servers' fast-download redirects (sv_wwwBaseURL).
//
// Browsers cannot fetch those files directly: download hosts send no CORS
// headers and are often plain http. The proxy only relays .pk3 files from
// public addresses on web ports, with size, time and concurrency limits, so it
// cannot be used to reach internal services or as a general-purpose proxy.

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isPrivateIPv4 } from './gateway.mjs';

const MAX_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const IDLE_TIMEOUT_MS = 30_000;
const MAX_URL_LENGTH = 2048;
const LOCAL_DOWNLOAD = /^\/(?:hosted|official)\/legacy\/[A-Za-z0-9_.-]+\.pk3$/;

/** Ports fast-download hosts use: the web defaults and unprivileged ports. */
function allowedPort(url) {
	const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
	return port === 80 || port === 443 || (port >= 1024 && port <= 65535);
}

export function validateTarget(raw) {
	if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
		return null;
	}
	let url;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return null;
	}
	if (url.username || url.password || !/\.pk3$/i.test(url.pathname) || !allowedPort(url)) {
		return null;
	}
	// IPv6 literals are not supported (and not used by ET download hosts)
	if (url.hostname.startsWith('[')) {
		return null;
	}
	return url;
}

async function resolvePublic(hostname) {
	const address = net.isIPv4(hostname) ? hostname : (await dns.lookup(hostname, { family: 4 })).address;
	return isPrivateIPv4(address) ? null : address;
}

function request(url, address, referer) {
	const lib = url.protocol === 'https:' ? https : http;
	return new Promise((resolve, reject) => {
		const req = lib.get(url, {
			// Connect to the address we checked, so DNS can't change in between.
			lookup: (_host, opts, cb) => (opts?.all ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4)),
			headers: { 'User-Agent': 'ETLegacy etjs', Accept: '*/*', ...(referer ? { Referer: referer } : {}) },
			timeout: IDLE_TIMEOUT_MS,
		}, resolve);
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', reject);
	});
}

export class DownloadProxy {
	/**
	 * @param {object} [options]
	 * @param {(req: import('node:http').IncomingMessage) => string} [options.clientAddress]
	 * @param {number} [options.maxPerClient] concurrent downloads per client
	 * @param {number} [options.maxTotal] concurrent downloads overall
	 */
	constructor({ clientAddress = (req) => req.socket.remoteAddress ?? '', maxPerClient = 2, maxTotal = 64, log = console } = {}) {
		this.clientAddress = clientAddress;
		this.maxPerClient = maxPerClient;
		this.maxTotal = maxTotal;
		this.log = log;
		this.active = new Map();
		this.total = 0;
	}

	/** Handles GET /dl?url=<pk3 url>&ref=<et://server>. Returns false for other paths. */
	async handle(req, res, url) {
		if (url.pathname !== '/dl') {
			return false;
		}
		const send = (status, text) => {
			if (!res.headersSent) {
				res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
			}
			res.end(text);
		};
		let target = validateTarget(url.searchParams.get('url'));
		const ref = url.searchParams.get('ref') ?? '';
		const referer = /^et:\/\/[\w.:-]{1,64}$/.test(ref) ? ref : '';
		if (!target) {
			send(400, 'Bad download URL');
			return true;
		}
		// "etjs host" games point their downloads at this web server itself
		// (/hosted/ on a home machine, /official/ on the relay): no proxying
		if (target.host === String(req.headers.host ?? '') && LOCAL_DOWNLOAD.test(target.pathname)) {
			res.writeHead(302, { Location: target.pathname, 'Cache-Control': 'no-store' });
			res.end();
			return true;
		}

		const client = this.clientAddress(req);
		const count = this.active.get(client) ?? 0;
		if (count >= this.maxPerClient || this.total >= this.maxTotal) {
			send(429, 'Too many downloads');
			return true;
		}
		this.active.set(client, count + 1);
		this.total++;
		let released = false;
		const release = () => {
			if (released) {
				return;
			}
			released = true;
			const left = (this.active.get(client) ?? 1) - 1;
			if (left > 0) {
				this.active.set(client, left);
			} else {
				this.active.delete(client);
			}
			this.total--;
		};
		res.on('close', release);

		let upstream = null;
		req.on('close', () => upstream?.destroy());
		try {
			for (let hop = 0; ; hop++) {
				const address = await resolvePublic(target.hostname);
				if (!address) {
					send(403, 'Download host not allowed');
					return true;
				}
				if (res.destroyed) {
					return true; // the browser gave up
				}
				upstream = await request(target, address, referer);
				upstream.on('error', () => res.destroy());
				const status = upstream.statusCode ?? 502;
				if (status >= 300 && status < 400 && upstream.headers.location) {
					upstream.resume();
					if (hop >= MAX_REDIRECTS) {
						send(502, 'Too many redirects');
						return true;
					}
					let next = null;
					try {
						next = validateTarget(new URL(upstream.headers.location, target).toString());
					} catch {
						next = null;
					}
					if (!next) {
						send(403, 'Redirect not allowed');
						return true;
					}
					target = next;
					continue;
				}
				if (status !== 200) {
					upstream.resume();
					send(status === 404 ? 404 : 502, `Upstream status ${status}`);
					return true;
				}
				const length = Number(upstream.headers['content-length'] ?? 0);
				if (!Number.isFinite(length) || length < 0 || length > MAX_BYTES) {
					upstream.destroy();
					send(413, 'File too large');
					return true;
				}
				res.writeHead(200, {
					'Content-Type': 'application/octet-stream',
					...(length ? { 'Content-Length': length } : {}),
					'Content-Disposition': 'attachment',
					'X-Content-Type-Options': 'nosniff',
					'Cache-Control': 'no-store',
				});
				if (req.method === 'HEAD') {
					upstream.destroy();
					res.end();
					return true;
				}
				let total = 0;
				upstream.on('data', (chunk) => {
					total += chunk.length;
					if (total > MAX_BYTES) {
						upstream.destroy();
						res.destroy();
					}
				});
				upstream.pipe(res);
				return true;
			}
		} catch (error) {
			if (!res.headersSent) {
				send(502, 'Download failed');
			} else {
				res.destroy();
			}
			this.log.warn(`download proxy: ${target.host}: ${error.message}`);
			return true;
		}
	}
}
