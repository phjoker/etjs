#!/usr/bin/env node
// Builds the static copy of the site for GitHub Pages.
//
//   node scripts/pages-site.mjs [outDir]   (default _site)
//
// With ETJS_RELAY_URL (e.g. https://relay.example.org): the full, playable
// site. The pages, the client and its settings come from GitHub Pages; the
// server list, the gateway and the download proxy from that etjs server,
// which must list this site in ETJS_ALLOWED_ORIGINS. The game packs come
// from the mirror in web/public/config.js. Needs the built client
// (web/public/engine).
//
// Without it: the home page only. Nothing is playable there, so the page says
// so: "Deploy" links lead to the getting-started guide, the live server board
// and counters become a "How to play today" section, and <html data-static>
// tells home.js there is no live server list.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web/public');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, '_site'));
const REPO = 'https://github.com/patryk-hd/etjs';
const GUIDE = `${REPO}/blob/main/docs/GETTING-STARTED.md`;
const PRELOAD = /<!-- start the server list request[^>]*-->\n<link rel="preload" href="[^"]*api\/servers"[^>]*>\n/;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

if (process.env.ETJS_RELAY_URL) {
	await playableSite(process.env.ETJS_RELAY_URL);
} else {
	earlyAccessSite();
}
console.log(`Pages site written to ${OUT}`);

async function playableSite(address) {
	const relay = new URL(address);
	const local = ['localhost', '127.0.0.1'].includes(relay.hostname);
	if (relay.protocol !== 'https:' && !(local && relay.protocol === 'http:')) {
		throw new Error('ETJS_RELAY_URL must be an https:// address (pages on https can only reach https)');
	}
	if (!fs.existsSync(path.join(SRC, 'engine/etl.wasm'))) {
		throw new Error('the client is not built: run make client first');
	}
	fs.cpSync(SRC, OUT, { recursive: true, filter: (file) => path.basename(file) !== '.DS_Store' });

	const { config } = await import(pathToFileURL(path.join(SRC, 'config.js')).href);
	const settings = { ...config, relay: relay.origin };
	if (process.env.ETJS_GAME_FILES_URL) {
		settings.gameFiles = process.env.ETJS_GAME_FILES_URL;
	}
	fs.writeFileSync(path.join(OUT, 'config.js'), `export const config = ${JSON.stringify(settings)};\n`);

	// GitHub Pages can't send headers: the same policy as the etjs server, as far as a page can set it
	const policy = [
		"default-src 'self'",
		"script-src 'self' 'wasm-unsafe-eval'",
		"style-src 'self'",
		"img-src 'self' data:",
		`connect-src 'self' ${relay.origin} ${relay.origin.replace(/^http/, 'ws')} ${new URL(settings.gameFiles).origin}`,
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
	].join('; ');
	for (const page of ['index.html', 'play/index.html']) {
		const file = path.join(OUT, page);
		let html = fs.readFileSync(file, 'utf8');
		if (!PRELOAD.test(html)) {
			throw new Error(`pages-site: server list preload not found in ${page}`);
		}
		html = html.replace(/(<link rel="preload" href=")[^"]*api\/servers"/, `$1${relay.origin}/api/servers"`);
		html = swap(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">`);
		fs.writeFileSync(file, html);
	}
}

function earlyAccessSite() {
	for (const file of ['favicon.svg', 'config.js', 'site.js']) {
		fs.copyFileSync(path.join(SRC, file), path.join(OUT, file));
	}
	fs.cpSync(path.join(SRC, 'assets'), path.join(OUT, 'assets'), { recursive: true });

		let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8').replaceAll('"play/"', `"${GUIDE}"`);
	html = swap(html, '<a href="#servers">Servers</a>', '<a href="#how-to-play">How to play</a>');
	html = swap(html, `<a class="btn btn--small" href="${GUIDE}">Deploy</a>`, `<a class="btn btn--small" href="${GUIDE}">Get started</a>`);
	html = swap(html, '<p class="overline">ET: Legacy 2.86 · WebAssembly · no install</p>',
		'<p class="overline">ET: Legacy 2.86 · WebAssembly · early access</p>');
	html = html.replace(/<p class="lede">The objective-based WWII teamplay shooter, back in the field[^<]*<\/p>/, () =>
		'<p class="lede">The objective-based WWII teamplay shooter, running in your browser on real ET: Legacy servers. <b>Not playable online yet:</b> for now you run etjs on your own computer, then join public servers from a browser tab.</p>');
	html = swap(html, `Deploy now
					</a>
					<a class="btn btn--ghost" href="#servers">Find a server</a>`, `Get started
					</a>
					<a class="btn btn--ghost" href="${REPO}">View on GitHub</a>`);
	html = swap(html, '<span>Live public servers</span>', '<span>Not hosted online yet</span>');
	html = swap(html, 'a patch hunt. Not anymore.', 'a patch hunt. Not for long.');
	html = html.replace(/\n\t*<dl>\s*<dt>Servers online<\/dt>[\s\S]*?<\/dl>/, '');
	html = swap(html, '<span class="stamp">Open to all</span>', '<span class="stamp">Early access</span>');
	html = html.replace(/<section class="section section--olive" id="servers">[\s\S]*?<\/section>/, howToPlay());
	html = swap(html, `<p class="lede">Your squad is already out there.</p>
			<a class="btn" href="${GUIDE}">Deploy now</a>`, `<p class="lede">Your squad is already out there.</p>
			<a class="btn" href="${GUIDE}">Get started</a>`);
	html = swap(html, 'Enemy Territory <span>one click away</span>', 'Enemy Territory <span>in your browser</span>');
	for (const gone of ['id="servers"', 'data-stat=', 'Deploy now', 'one click away']) {
		if (html.includes(gone)) {
			throw new Error(`pages-site: ${gone} is still in the static page`);
		}
	}
	html = swap(html, html.match(PRELOAD)?.[0] ?? 'server list preload', '');
	html = swap(html, '<html lang="en">', '<html lang="en" data-static>');
	fs.writeFileSync(path.join(OUT, 'index.html'), html);
}

/** Replace text that must exist, so a change to index.html can't slip by. */
function swap(text, from, to) {
	if (!text.includes(from)) {
		throw new Error(`pages-site: text not found in index.html: ${from.slice(0, 80)}`);
	}
	return text.replace(from, to);
}

function howToPlay() {
	return `<section class="section section--olive" id="how-to-play">
		<div class="wrap">
			<div class="section__head">
				<p class="overline">Early access</p>
				<h2>How to play today</h2>
				<p class="lede">etjs isn't hosted online yet. Run it on your own computer and your browser joins the same public ET: Legacy servers as everyone else. It takes about 20 minutes, most of it downloads.</p>
			</div>
			<div class="steps">
				<div class="step">
					<h3>Build</h3>
					<p>Install Node.js and the Emscripten SDK, download etjs from GitHub and build the game client with one command.</p>
				</div>
				<div class="step">
					<h3>Supply</h3>
					<p>Nothing to collect: the first time you play, your browser downloads the original game files (228&nbsp;MB) and keeps them.</p>
				</div>
				<div class="step">
					<h3>Deploy</h3>
					<p>Start etjs, open it in your browser, pick a browser-ready server and fight alongside players on the desktop game.</p>
				</div>
			</div>
			<p class="section__cta"><a class="btn" href="${GUIDE}">Read the step-by-step guide</a></p>
		</div>
	</section>`;
}
