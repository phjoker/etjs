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
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web/public');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, '_site'));
const PRELOAD = /(<link rel="preload" href=")[^"]*api\/servers"/;
// the folder the site is served from: /etjs/, or a fork's own name
const REPOSITORY = (process.env.GITHUB_REPOSITORY ?? 'patryk-hd/etjs').split('/')[1];
const BASE = REPOSITORY.endsWith('.github.io') ? '/' : `/${REPOSITORY}/`;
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

const pages = ['index.html', 'room/index.html', '404.html'];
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
	if (page === '404.html') {
		html = html.replaceAll(/((?:src|href)=")\//g, `$1${BASE}`);
	}
	if (!html.includes('<meta charset="utf-8">')) {
		throw new Error(`pages-site: no <meta charset> in ${page} to put the policy after`);
	}
	html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">`);
	fs.writeFileSync(file, html);
}

// Browsers keep files for a while. Each address carries the version of what it
// leads to, so after an update nobody runs a mix of old and new files. The
// engine has a version of its own: it is large and changes less often.
const published = fs.readdirSync(OUT, { recursive: true }).map((file) => file.split(path.sep).join('/'))
	.filter((file) => fs.statSync(path.join(OUT, file)).isFile()).sort();
const isEngine = (file) => file.startsWith('engine/');
const versionOf = (files) => {
	const hash = createHash('sha256');
	for (const file of files) {
		hash.update(`${file}\0`).update(fs.readFileSync(path.join(OUT, file)));
	}
	return hash.digest('hex').slice(0, 10);
};
const versions = { engine: versionOf(published.filter(isEngine)), site: versionOf(published.filter((file) => !isEngine(file))) };
const versioned = (link) => `${link}?v=${/(^|\/)engine\//.test(link) ? versions.engine : versions.site}`;
for (const file of published.filter((name) => !isEngine(name) && /\.(html|css|js|webmanifest)$/.test(name))) {
	const before = fs.readFileSync(path.join(OUT, file), 'utf8');
	let text = before;
	if (file.endsWith('.html')) {
		text = text.replace(/((?:src|href)=")((?!https?:)[^"#?]+\.\w+)"/g, (all, start, link) => `${start}${versioned(link)}"`)
			.replace(/srcset="([^"]+)"/g, (all, list) => `srcset="${list.replace(/[^\s,]+\.\w+(?= )/g, versioned)}"`);
	} else if (file.endsWith('.css')) {
		text = text.replace(/url\("((?!data:)[^"]+)"\)/g, (all, link) => `url("${versioned(link)}")`);
	} else if (file.endsWith('.webmanifest')) {
		text = text.replace(/("src": ")([^"]+)"/g, (all, start, link) => `${start}${versioned(link)}"`);
	} else {
		text = text.replace(/(from ')(\.[^']+\.js)'/g, (all, start, link) => `${start}${versioned(link)}'`)
			.replace(/new URL\((['`])([^'`]*[^'`/.])\1, import\.meta\.url\)/g, (all, quote, link) => `new URL(${quote}${versioned(link)}${quote}, import.meta.url)`);
		if (/from '\.[^'?]+'/.test(text)) {
			throw new Error(`pages-site: ${file} imports a file without its version`);
		}
	}
	if (text !== before) {
		fs.writeFileSync(path.join(OUT, file), text);
	}
}
console.log(`Pages site written to ${OUT}${relay ? `, with public servers through ${relay.origin}` : ''}`);
