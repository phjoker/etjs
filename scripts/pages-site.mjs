#!/usr/bin/env node
// Builds the static copy of the site for GitHub Pages.
//
//   node scripts/pages-site.mjs [outDir]   (default _site)
//
// Rooms need nothing but this copy: the match runs in a player's browser. The
// game packs come from the mirror in web/public/config.js. Needs the built
// client (web/public/engine).
//
// With ETJS_RELAY_URL (e.g. https://relay.example.org) players can also join
// public servers: the server list, the gateway and the download proxy come
// from that etjs server, which must list this site in ETJS_ALLOWED_ORIGINS.
// Without it, everything about public servers is left out: the play page and
// what stands between <!-- servers --> and <!-- /servers --> on the home page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web/public');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, '_site'));
const PRELOAD = /(<link rel="preload" href=")[^"]*api\/servers"/;
const SERVERS_ONLY = /[ \t]*<!-- servers -->\n[\s\S]*?<!-- \/servers -->\n/g;

const relay = process.env.ETJS_RELAY_URL ? new URL(process.env.ETJS_RELAY_URL) : null;
if (relay) {
	const local = ['localhost', '127.0.0.1'].includes(relay.hostname);
	if (relay.protocol !== 'https:' && !(local && relay.protocol === 'http:')) {
		throw new Error('ETJS_RELAY_URL must be an https:// address (pages on https can only reach https)');
	}
}
for (const file of ['engine/etl.wasm', 'engine/server/etlded.wasm']) {
	if (!fs.existsSync(path.join(SRC, file))) {
		throw new Error('the client is not built: run make client first');
	}
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true, filter: (file) => path.basename(file) !== '.DS_Store' });

const { config } = await import(pathToFileURL(path.join(SRC, 'config.js')).href);
const settings = { ...config, relay: relay?.origin ?? null };
if (process.env.ETJS_GAME_FILES_URL) {
	settings.gameFiles = process.env.ETJS_GAME_FILES_URL;
}
fs.writeFileSync(path.join(OUT, 'config.js'), `export const config = ${JSON.stringify(settings)};\n`);

// GitHub Pages can't send headers: the same policy as the etjs server, as far as a page can set it
const outside = [new URL(settings.gameFiles).origin, ...settings.rooms.relays.map((address) => new URL(address).origin)];
if (relay) {
	outside.push(relay.origin, relay.origin.replace(/^http/, 'ws'));
}
const policy = [
	"default-src 'self'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"style-src 'self'",
	"img-src 'self' data:",
	`connect-src 'self' ${outside.join(' ')}`,
	"worker-src 'self'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'self'",
].join('; ');

const pages = ['index.html', 'room/index.html'];
if (relay) {
	pages.push('play/index.html');
} else {
	fs.rmSync(path.join(OUT, 'play'), { recursive: true });
}
for (const page of pages) {
	const file = path.join(OUT, page);
	let html = fs.readFileSync(file, 'utf8');
	html = relay ? html.replace(PRELOAD, `$1${relay.origin}/api/servers"`) : html.replace(SERVERS_ONLY, '');
	if (!relay && /<!-- \/?servers -->|api\/servers|"play\/"|data-stat=/.test(html)) {
		throw new Error(`pages-site: ${page} still has something about public servers`);
	}
	if (!html.includes('<meta charset="utf-8">')) {
		throw new Error(`pages-site: no <meta charset> in ${page} to put the policy after`);
	}
	html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">`);
	fs.writeFileSync(file, html);
}
console.log(`Pages site written to ${OUT}${relay ? `, with public servers through ${relay.origin}` : ''}`);
