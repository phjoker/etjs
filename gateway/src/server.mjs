// etjs web server: the website, the WebAssembly client, the server list API,
// the fast-download proxy and the WebSocket-to-UDP gateway, all on one port.
//
//   ETJS_DATA_DIR        ET install with etmain/pak0.pk3 (default /Applications/ETLegacy).
//                        Players get the game packs from here; without them, their
//                        browsers download the free release from ETJS_GAME_FILES_URL
//   ETJS_GAME_FILES_URL  site with etmain/pak0.pk3 ... for browsers; must allow
//                        cross-origin requests (default: see web/public/config.js)
//   ETJS_PUBLIC_DIR      the website and client to serve (default web/public)
//   ETJS_HOST            listen address (default 127.0.0.1)
//   ETJS_PORT            HTTP port (default 8080)
//   ETJS_POLICY          gateway targets: "master" (default) or "any"
//   ETJS_ALLOW_PRIVATE   1 to let the gateway reach LAN servers (default: only on 127.0.0.1)
//   ETJS_ALLOWED_ORIGINS comma-separated page origins on other hosts (e.g. the website
//                        on GitHub Pages) allowed to use the gateway, the server list
//                        and the download proxy, besides this host's own pages
//   ETJS_TRUST_PROXY     1 when behind a reverse proxy that sets X-Forwarded-For
//   ETJS_CLIENT_VERSION  the engine's own ET: Legacy version (default v2.86.2); older
//                        versions listed in web/public/engine/legacy/versions.json
//                        (written by the build) are browser-ready too
//   ETJS_RELAY_PORTS     e.g. 27970-27999: run the relay for "etjs host" games on these UDP ports
//   ETJS_PUBLIC_HOST     address players use to reach the relay (required with ETJS_RELAY_PORTS)
//   ETJS_OFFICIAL_DIR    official ET: Legacy release folder; its legacy paks are served at
//                        /official/ for relayed games
//   ETJS_STATE_DIR       folder for what should survive a restart: servers players reported
//                        as not working in the browser (default .cache/gateway)
//   ETJS_HOSTED_*        set by scripts/host.mjs for a game hosted on this machine

import { createReadStream, promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { DownloadProxy } from './download-proxy.mjs';
import { clientAddressOf, DEFAULT_MASTERS, Gateway, MasterList, sameHostOrigin } from './gateway.mjs';
import { Relay } from './relay.mjs';
import { ServerBrowser } from './server-browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_DIR = path.resolve(process.env.ETJS_PUBLIC_DIR ?? path.join(ROOT, 'web/public'));
const DATA_DIR = path.resolve(process.env.ETJS_DATA_DIR ?? '/Applications/ETLegacy');
const HOST = process.env.ETJS_HOST ?? '127.0.0.1';
const PORT = Number(process.env.ETJS_PORT ?? 8080);
const POLICY = process.env.ETJS_POLICY ?? 'master';
const ALLOW_PRIVATE = (process.env.ETJS_ALLOW_PRIVATE ?? (HOST === '127.0.0.1' ? '1' : '0')) === '1';
const TRUST_PROXY = process.env.ETJS_TRUST_PROXY === '1';
const ALLOWED_ORIGINS = (process.env.ETJS_ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
const CLIENT_VERSION = process.env.ETJS_CLIENT_VERSION ?? 'v2.86.2';
const STATE_DIR = path.resolve(process.env.ETJS_STATE_DIR ?? path.join(ROOT, '.cache/gateway'));
// "etjs host" (scripts/host.mjs): the server it runs, the folder with that
// server's legacy paks, and the fast-download URL the server advertises.
const HOSTED_SERVERS = (process.env.ETJS_HOSTED_SERVERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const HOSTED_DIR = process.env.ETJS_HOSTED_DIR ? path.resolve(process.env.ETJS_HOSTED_DIR) : '';
// Relay for hosted games (see relay.mjs): public UDP ports for rooms, the
// address players use, and the official ET: Legacy folder whose legacy paks
// relayed games download from here.
const RELAY_PORTS = /^(\d{4,5})-(\d{4,5})$/.exec(process.env.ETJS_RELAY_PORTS ?? '');
const PUBLIC_HOST = process.env.ETJS_PUBLIC_HOST ?? (HOST === '0.0.0.0' ? '' : HOST);
const OFFICIAL_DIR = process.env.ETJS_OFFICIAL_DIR ? path.resolve(process.env.ETJS_OFFICIAL_DIR) : '';
if (RELAY_PORTS && !PUBLIC_HOST) {
	throw new Error('ETJS_RELAY_PORTS needs ETJS_PUBLIC_HOST, the address players connect to');
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
	throw new Error(`invalid ETJS_PORT "${process.env.ETJS_PORT}"`);
}

// The page's settings (web/public/config.js), with ours on top.
const { config: SITE_CONFIG } = await import(pathToFileURL(path.join(PUBLIC_DIR, 'config.js')).href);
const PAGE_CONFIG = { ...SITE_CONFIG, relay: '', gameFiles: process.env.ETJS_GAME_FILES_URL || SITE_CONFIG.gameFiles };
const CONFIG_JS = `export const config = ${JSON.stringify(PAGE_CONFIG)};\n`;
// other sites the pages connect to
const OUTSIDE = [new URL(PAGE_CONFIG.gameFiles).origin, ...PAGE_CONFIG.rooms.relays.map((address) => new URL(address).origin)].join(' ');

// Only the stock ET data is served from the local install. The legacy mod
// assets come from the etjs build so they match the compiled cgame/ui.
const DATA_FILES = { etmain: ['pak0.pk3', 'pak1.pk3', 'pak2.pk3'] };

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.so': 'application/octet-stream',
	'.pk3': 'application/octet-stream',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.ico': 'image/x-icon',
	'.txt': 'text/plain; charset=utf-8',
};
// worth compressing (pk3 files are zip archives already)
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.wasm', '.so', '.svg', '.txt', '.ttf']);
const MAX_COMPRESS_BYTES = 16 * 1024 * 1024;

const SECURITY_HEADERS = {
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Resource-Policy': 'same-origin',
	'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
	'X-Frame-Options': 'DENY',
};

function contentSecurityPolicy(req) {
	const host = String(req.headers.host ?? '').replace(/[^\w.:[\]-]/g, '');
	return [
		"default-src 'self'",
		// the engine compiles WebAssembly (itself and the cgame/ui side modules)
		"script-src 'self' 'wasm-unsafe-eval'",
		"style-src 'self'",
		"img-src 'self' data:",
		"font-src 'self'",
		`connect-src 'self' ws://${host} wss://${host} ${OUTSIDE}`,
		"worker-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join('; ');
}

function baseHeaders(req, type) {
	const headers = { ...SECURITY_HEADERS };
	if (type?.startsWith('text/html')) {
		headers['Content-Security-Policy'] = contentSecurityPolicy(req);
	}
	return headers;
}

function sendText(req, res, status, text) {
	if (res.headersSent) {
		res.destroy();
		return;
	}
	res.writeHead(status, { ...baseHeaders(req), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
	res.end(req.method === 'HEAD' ? undefined : text);
}

function sendJson(req, res, body, etag) {
	const headers = { ...baseHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag };
	if (req.headers['if-none-match'] === etag) {
		res.writeHead(304, headers).end();
		return;
	}
	res.writeHead(200, { ...headers, 'Content-Length': Buffer.byteLength(body) });
	res.end(req.method === 'HEAD' ? undefined : body);
}

// The server list is fetched on every page view: compress it once per update.
let serverList = { updated: -1 };
function serverListBodies() {
	if (serverList.updated !== serverBrowser.updated) {
		const raw = Buffer.from(serverBrowser.json);
		serverList = {
			updated: serverBrowser.updated,
			raw,
			br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }),
			gzip: zlib.gzipSync(raw),
		};
	}
	return serverList;
}

async function sendServerList(req, res) {
	// just after a start, wait briefly for the first list instead of an empty one
	await serverBrowser.ready(5000);
	const etag = `W/"${serverBrowser.updated.toString(36)}"`;
	const headers = { ...baseHeaders(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding, Origin' };
	if (req.headers['if-none-match'] === etag) {
		res.writeHead(304, headers).end();
		return;
	}
	const bodies = serverListBodies();
	const encoding = pickEncoding(req);
	const body = encoding ? bodies[encoding] : bodies.raw;
	res.writeHead(200, { ...headers, ...(encoding ? { 'Content-Encoding': encoding } : {}), 'Content-Length': body.length });
	res.end(req.method === 'HEAD' ? undefined : body);
}

// Compressed copies of static files, made on first request and kept while the file is unchanged.
const compressed = new Map();
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

async function compressedCopy(file, stat, encoding) {
	const key = `${file}\0${encoding}`;
	const version = `${stat.size}-${stat.mtimeMs}`;
	let entry = compressed.get(key);
	if (!entry || entry.version !== version) {
		const raw = await fs.readFile(file);
		const promise = encoding === 'br'
			? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
			: gzip(raw, { level: 9 });
		entry = { version, promise };
		compressed.set(key, entry);
		promise.catch(() => compressed.delete(key));
	}
	return entry.promise;
}

function pickEncoding(req) {
	const accepted = String(req.headers['accept-encoding'] ?? '');
	if (/\bbr\b/.test(accepted)) {
		return 'br';
	}
	if (/\bgzip\b/.test(accepted)) {
		return 'gzip';
	}
	return null;
}

async function sendFile(req, res, file) {
	let stat;
	try {
		stat = await fs.stat(file);
	} catch {
		stat = null;
	}
	if (!stat?.isFile()) {
		sendText(req, res, 404, 'Not found');
		return;
	}
	const ext = path.extname(file).toLowerCase();
	const type = MIME[ext] ?? 'application/octet-stream';
	const etag = `W/"${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`;
	const headers = {
		...baseHeaders(req, type),
		'Content-Type': type,
		// no hashed file names yet: always revalidate, which is a cheap 304
		'Cache-Control': 'no-cache',
		ETag: etag,
		'Last-Modified': stat.mtime.toUTCString(),
	};
	const compressible = COMPRESSIBLE.has(ext) && stat.size > 1024 && stat.size <= MAX_COMPRESS_BYTES;
	if (compressible) {
		headers.Vary = 'Accept-Encoding';
	}
	if (req.headers['if-none-match'] === etag) {
		res.writeHead(304, headers).end();
		return;
	}
	const encoding = compressible ? pickEncoding(req) : null;
	if (encoding) {
		const body = await compressedCopy(file, stat, encoding);
		res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': body.length });
		res.end(req.method === 'HEAD' ? undefined : body);
		return;
	}
	res.writeHead(200, { ...headers, 'Content-Length': stat.size });
	if (req.method === 'HEAD') {
		res.end();
		return;
	}
	const stream = createReadStream(file);
	stream.on('error', () => res.destroy());
	stream.pipe(res);
}

let manifestCache = { at: 0, json: '', etag: '' };
async function manifest() {
	if (Date.now() - manifestCache.at < 10_000) {
		return manifestCache;
	}
	const files = [];
	for (const [game, names] of Object.entries(DATA_FILES)) {
		for (const name of names) {
			try {
				const stat = await fs.stat(path.join(DATA_DIR, game, name));
				// version changes when the file does, so browsers refresh their cached copy
				const version = `${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}`;
				files.push({ path: `${game}/${name}`, url: `/data/${game}/${name}`, size: stat.size, version });
			} catch {
				// optional file missing
			}
		}
	}
	const json = JSON.stringify({ files });
	manifestCache = { at: Date.now(), json, etag: `W/"${files.map((f) => f.version).join('.')}"` };
	return manifestCache;
}

/** Map a URL path to a file under web/public, or null if it isn't one. */
function publicFile(pathname) {
	let decoded;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	if (decoded.includes('\0') || decoded.includes('\\')) {
		return null;
	}
	if (decoded.endsWith('/')) {
		decoded += 'index.html';
	} else if (!path.posix.extname(decoded)) {
		decoded += '/index.html'; // /play -> /play/index.html
	}
	const segments = decoded.split('/').filter(Boolean);
	// no dotfiles, no traversal
	if (segments.some((s) => s.startsWith('.'))) {
		return null;
	}
	const file = path.join(PUBLIC_DIR, ...segments);
	return file.startsWith(PUBLIC_DIR + path.sep) ? file : null;
}

const clientAddress = (req) => clientAddressOf(req, TRUST_PROXY);
const masterList = new MasterList();
async function shippedVersions() {
	try {
		const { versions = [] } = JSON.parse(await fs.readFile(path.join(PUBLIC_DIR, 'engine/legacy/versions.json'), 'utf8'));
		return versions.filter((v) => /^legacy_v[\w.-]+$/.test(v)).map((v) => v.slice('legacy_'.length));
	} catch {
		return [];
	}
}
const serverBrowser = new ServerBrowser({
	masterList,
	version: [CLIENT_VERSION, ...await shippedVersions()],
	reportsFile: path.join(STATE_DIR, 'incompatible-servers.json'),
});
await serverBrowser.loadReports();
const downloads = new DownloadProxy({ clientAddress });
const relay = RELAY_PORTS
	? new Relay({ ports: [Number(RELAY_PORTS[1]), Number(RELAY_PORTS[2])], publicHost: PUBLIC_HOST, masters: DEFAULT_MASTERS, clientAddress })
	: null;
const gateway = new Gateway({
	policy: POLICY,
	allowPrivate: ALLOW_PRIVATE,
	masterList,
	clientAddress,
	hostedServers: HOSTED_SERVERS,
	relay,
	allowOrigin: (origin, req) => ALLOWED_ORIGINS.includes(origin) || sameHostOrigin(origin, req),
});

const SERVER_ADDR = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;
// any pack can bring its own cgame; the page replaces unusual characters
const MODIFIED_PAK = /^legacy\/([A-Za-z0-9_.-]{1,80})$/;

/**
 * POST /api/servers/incompatible {"addr": "ip:port", "pak": "legacy/<pack name>"}
 * The client found that a listed server runs modified game code. Accepted only
 * from our own pages, and only if this player relayed to that server in the
 * last 15 minutes, so nobody can hide servers they never joined.
 */
async function reportIncompatible(req, res) {
	if (!sameHostOrigin(req.headers.origin, req) && !ALLOWED_ORIGINS.includes(req.headers.origin)) {
		sendText(req, res, 403, 'Forbidden');
		return;
	}
	let body = '';
	for await (const chunk of req) {
		body += chunk;
		if (body.length > 512) {
			sendText(req, res, 413, 'Too large');
			return;
		}
	}
	let report;
	try {
		report = JSON.parse(body);
	} catch {
		sendText(req, res, 400, 'Bad request');
		return;
	}
	const addr = typeof report?.addr === 'string' ? report.addr : '';
	const pak = typeof report?.pak === 'string' ? report.pak : '';
	const [, pakName] = MODIFIED_PAK.exec(pak) ?? [];
	if (!SERVER_ADDR.test(addr) || !pakName) {
		sendText(req, res, 400, 'Bad request');
		return;
	}
	if (!gateway.playedRecently(clientAddress(req), addr)) {
		sendText(req, res, 403, 'Not played');
		return;
	}
	serverBrowser.flag(addr, pakName);
	res.writeHead(204, { 'Cache-Control': 'no-store' });
	res.end();
}

// What pages on ETJS_ALLOWED_ORIGINS may read from here.
const CROSS_ORIGIN = /^\/(?:api\/servers(?:\/incompatible)?|dl|(?:official|hosted)\/.*)$/;

/** Let pages on the allowed origins use the API. Returns true when it answered (a preflight). */
function handleCors(req, res) {
	const { origin } = req.headers;
	if (!ALLOWED_ORIGINS.includes(origin) || !CROSS_ORIGIN.test(String(req.url).split('?')[0])) {
		return false;
	}
	res.setHeader('Access-Control-Allow-Origin', origin);
	res.setHeader('Vary', 'Origin');
	if (req.method !== 'OPTIONS') {
		return false;
	}
	res.writeHead(204, {
		'Access-Control-Allow-Methods': 'GET, POST',
		'Access-Control-Allow-Headers': 'Content-Type',
		'Access-Control-Max-Age': '86400',
	});
	res.end();
	return true;
}

async function route(req, res) {
	if (handleCors(req, res)) {
		return;
	}
	if (req.method === 'POST' && req.url === '/api/servers/incompatible') {
		await reportIncompatible(req, res);
		return;
	}
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		res.setHeader('Allow', 'GET, HEAD');
		sendText(req, res, 405, 'Method not allowed');
		return;
	}
	let url;
	try {
		url = new URL(req.url ?? '/', 'http://localhost');
	} catch {
		sendText(req, res, 400, 'Bad request');
		return;
	}
	if (await downloads.handle(req, res, url)) {
		return;
	}
	if (url.pathname === '/api/servers') {
		await sendServerList(req, res);
		return;
	}
	if (url.pathname === '/config.js') {
		res.writeHead(200, { ...baseHeaders(req), 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(CONFIG_JS) });
		res.end(req.method === 'HEAD' ? undefined : CONFIG_JS);
		return;
	}
	if (url.pathname === '/play' || url.pathname === '/room') {
		// the page's own links are relative to /play/
		res.writeHead(302, { Location: `${url.pathname}/${url.search}`, 'Cache-Control': 'no-store' });
		res.end();
		return;
	}
	if (url.pathname === '/data/manifest.json') {
		const { json, etag } = await manifest();
		sendJson(req, res, json, etag);
		return;
	}
	const hosted = /^\/hosted\/legacy\/([A-Za-z0-9_.-]+\.pk3)$/.exec(url.pathname);
	if (hosted && HOSTED_DIR) {
		// the hosted server's own paks (fast download for its players)
		await sendFile(req, res, path.join(HOSTED_DIR, 'legacy', hosted[1]));
		return;
	}
	const official = /^\/official\/legacy\/(legacy_v[0-9.]+\.pk3)$/.exec(url.pathname);
	if (official && OFFICIAL_DIR) {
		// the official ET: Legacy release paks, for games behind the relay
		await sendFile(req, res, path.join(OFFICIAL_DIR, 'legacy', official[1]));
		return;
	}
	const data = /^\/data\/([a-z0-9_]+)\/([A-Za-z0-9_.-]+\.pk3)$/.exec(url.pathname);
	if (data) {
		const [, game, name] = data;
		if (!Object.hasOwn(DATA_FILES, game) || !DATA_FILES[game].includes(name)) {
			sendText(req, res, 404, 'Not found');
			return;
		}
		await sendFile(req, res, path.join(DATA_DIR, game, name));
		return;
	}
	const file = publicFile(url.pathname);
	if (!file) {
		sendText(req, res, 404, 'Not found');
		return;
	}
	await sendFile(req, res, file);
}

const server = http.createServer((req, res) => {
	route(req, res).catch((error) => {
		console.error(`request ${req.method} ${req.url}: ${error.stack ?? error}`);
		sendText(req, res, 500, 'Internal error');
	});
});
server.headersTimeout = 15_000;
server.requestTimeout = 30_000; // time to receive the request; responses may stream longer
server.keepAliveTimeout = 10_000;

server.on('upgrade', (req, socket, head) => {
	try {
		if (!relay?.handleUpgrade(req, socket, head) && !gateway.handleUpgrade(req, socket, head)) {
			socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
		}
	} catch (error) {
		console.error(`upgrade ${req.url}: ${error.stack ?? error}`);
		socket.destroy();
	}
});
server.on('clientError', (error, socket) => {
	// Browsers open spare connections. Anything written to one that timed out
	// unused would be read as the answer to their next request: just close it.
	if (socket.writable && error.code !== 'ERR_HTTP_REQUEST_TIMEOUT') {
		socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
	} else {
		socket.destroy();
	}
});

process.on('unhandledRejection', (error) => {
	console.error(`unhandled rejection: ${error?.stack ?? error}`);
});

// The master list feeds both the gateway policy and the website's server list.
masterList
	.start()
	.catch((error) => console.warn(`master list: ${error.message}`))
	.finally(() => serverBrowser.start());

server.listen(PORT, HOST, () => {
	console.log(`etjs: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/`);
	manifest().then(({ json }) => {
		const local = json.includes('etmain/pak0.pk3');
		console.log(local ? `game files: ${DATA_DIR}` : `game files: none in ${DATA_DIR}; browsers download them from ${PAGE_CONFIG.gameFiles}`);
	}).catch(() => {});
	console.log(`gateway policy: ${POLICY}${ALLOW_PRIVATE ? ' (+ LAN servers)' : ''}${TRUST_PROXY ? ', behind proxy' : ''}`);
	if (relay) {
		relay.start()
			.then(() => console.log(`relay: rooms on ${relay.publicAddress}:${relay.ports[0]}-${relay.ports[1]}${OFFICIAL_DIR ? '' : ' (no ETJS_OFFICIAL_DIR: relayed games fall back to slow downloads)'}`))
			.catch((error) => console.error(`relay: ${error.message}`));
	}
});

function shutdown(signal) {
	console.log(`${signal}: shutting down`);
	gateway.close();
	relay?.close();
	serverBrowser.stop();
	server.close(() => process.exit(0));
	server.closeAllConnections?.();
	setTimeout(() => process.exit(0), 3000).unref();
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
