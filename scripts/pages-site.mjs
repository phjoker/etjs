#!/usr/bin/env node
// Builds the static GitHub Pages copy of the etjs home page.
//
//   node scripts/pages-site.mjs [outDir]   (default _site)
//
// GitHub Pages serves the project under /etjs/ and runs no gateway, so:
// - absolute paths (/assets/..., /favicon.svg, /) become relative;
// - nothing is playable here (playing needs an etjs server with the game
//   data), so the page says so: "Deploy" links lead to the getting-started
//   guide, and the live server board and counters become a "How to play
//   today" section;
// - the /api/servers preload is dropped;
// - <html data-static> tells home.js there is no live server list here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web/public');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, '_site'));
const REPO = 'https://github.com/patryk-hd/etjs';
const GUIDE = `${REPO}/blob/main/docs/GETTING-STARTED.md`;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.cpSync(path.join(SRC, 'assets'), path.join(OUT, 'assets'), { recursive: true });
fs.copyFileSync(path.join(SRC, 'favicon.svg'), path.join(OUT, 'favicon.svg'));

function relative(text) {
	return text
		.replaceAll('"/play/"', `"${GUIDE}"`)
		.replaceAll('"/assets/', '"assets/')
		.replaceAll("'/assets/", "'./")
		.replaceAll('"/favicon.svg"', '"favicon.svg"')
		.replaceAll('href="/"', 'href="./"');
}

/** Replace text that must exist, so a change to index.html can't slip by. */
function swap(text, from, to) {
	if (!text.includes(from)) {
		throw new Error(`pages-site: text not found in index.html: ${from.slice(0, 80)}`);
	}
	return text.replace(from, to);
}

const HOW_TO_PLAY = `<section class="section section--olive" id="how-to-play">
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
					<p>Add the original game files (pak0&ndash;pak2.pk3, from the free 2003 release or any install). etjs can't ship them.</p>
				</div>
				<div class="step">
					<h3>Deploy</h3>
					<p>Start etjs, open it in your browser, pick a browser-ready server and fight alongside players on the desktop game.</p>
				</div>
			</div>
			<p class="section__cta"><a class="btn" href="${GUIDE}">Read the step-by-step guide</a></p>
		</div>
	</section>`;

let html = relative(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8'));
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
html = html.replace(/<section class="section section--olive" id="servers">[\s\S]*?<\/section>/, HOW_TO_PLAY);
html = swap(html, `<p class="lede">Your squad is already out there.</p>
			<a class="btn" href="${GUIDE}">Deploy now</a>`, `<p class="lede">Your squad is already out there.</p>
			<a class="btn" href="${GUIDE}">Get started</a>`);
html = swap(html, 'Enemy Territory <span>one click away</span>', 'Enemy Territory <span>in your browser</span>');
for (const gone of ['id="servers"', 'data-stat=', 'Deploy now', 'one click away']) {
	if (html.includes(gone)) {
		throw new Error(`pages-site: ${gone} is still in the static page`);
	}
}
// no server list to preload on Pages
html = html.replace(/<!-- start the server list request[^>]*-->\n<link rel="preload" href="\/api\/servers"[^>]*>\n/, '');
html = html.replace('<html lang="en">', '<html lang="en" data-static>');
if (html.includes('"/')) {
	// fail loudly if a new absolute path appears that this script doesn't handle
	const left = [...html.matchAll(/(?:href|src)="\/[^"]*"/g)].map((m) => m[0]);
	if (left.length) {
		throw new Error(`absolute paths left in index.html: ${left.join(', ')}`);
	}
}
fs.writeFileSync(path.join(OUT, 'index.html'), html);

// home.js imports servers.js by absolute path
const home = path.join(OUT, 'assets/home.js');
fs.writeFileSync(home, relative(fs.readFileSync(home, 'utf8')));

// stylesheets load fonts by absolute path; make them relative to assets/
for (const name of fs.readdirSync(path.join(OUT, 'assets'))) {
	if (name.endsWith('.css')) {
		const file = path.join(OUT, 'assets', name);
		fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('url("/assets/', 'url("'));
	}
}

console.log(`Pages site written to ${OUT}`);
