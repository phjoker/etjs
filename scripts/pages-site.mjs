#!/usr/bin/env node
// Builds the static GitHub Pages copy of the etjs home page.
//
//   node scripts/pages-site.mjs [outDir]   (default _site)
//
// GitHub Pages serves the project under /etjs/ and runs no gateway, so:
// - absolute paths (/assets/..., /favicon.svg, /) become relative;
// - "Deploy" links (/play/) point to the README's quick start, since playing
//   needs an etjs server with the game data;
// - the /api/servers preload is dropped;
// - <html data-static> tells home.js there is no live server list here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'web/public');
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, '_site'));
const QUICK_START = 'https://github.com/patryk-hd/etjs#quick-start';

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.cpSync(path.join(SRC, 'assets'), path.join(OUT, 'assets'), { recursive: true });
fs.copyFileSync(path.join(SRC, 'favicon.svg'), path.join(OUT, 'favicon.svg'));

function relative(text) {
	return text
		.replaceAll('"/play/"', `"${QUICK_START}"`)
		.replaceAll('"/assets/', '"assets/')
		.replaceAll("'/assets/", "'./")
		.replaceAll('"/favicon.svg"', '"favicon.svg"')
		.replaceAll('href="/"', 'href="./"');
}

let html = relative(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8'));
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
