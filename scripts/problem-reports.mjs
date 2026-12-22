#!/usr/bin/env node
// Collects the reports players sent with "Report a problem":
//   node scripts/problem-reports.mjs             save and show the new ones
//   node scripts/problem-reports.mjs --new-key   make the key pair (once)
//
// The private key is the only thing that opens them. It stays in
// ~/.config/etjs/ on this computer; config.js has the public half. The relays
// drop reports after 60 days or whenever they like: collect once a week.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../web/public/config.js';
import { fetchFrom, newMailbox, openMailbox, topicOf, unseal } from '../web/public/rooms/mailbox.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = process.env.ETJS_REPORTS_KEY || path.join(os.homedir(), '.config/etjs/reports-key.json');
const OUT = process.env.ETJS_REPORTS_DIR || path.join(ROOT, 'problem-reports');
const SEEN = path.join(OUT, '.seen');
const MAX_CONTENT = 80_000;
// written by strangers: keep it from controlling the terminal
const plain = (value) => String(value ?? '').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '?');
const home = (file) => file.replace(os.homedir(), '~');

if (process.argv.includes('--new-key')) {
	fs.mkdirSync(path.dirname(KEY), { recursive: true, mode: 0o700 });
	const mailbox = await newMailbox();
	try {
		fs.writeFileSync(KEY, `${JSON.stringify(mailbox)}\n`, { mode: 0o600, flag: 'wx' });
	} catch (error) {
		if (error.code !== 'EEXIST') {
			throw error;
		}
		console.error(`There is a key already: ${home(KEY)}. Without it, reports sent so far can't be read. Move it away first if you really want a new one.`);
		process.exit(1);
	}
	console.log(`The private key is in ${home(KEY)}. Keep a copy in a safe place and never share it.\nFor reportsTo in web/public/config.js:\n${mailbox.address}`);
	process.exit(0);
}

if (!fs.existsSync(KEY)) {
	console.error(`No key at ${home(KEY)}. Only the one who has it can read the reports.`);
	process.exit(1);
}
const mailbox = JSON.parse(fs.readFileSync(KEY, 'utf8'));
if (mailbox.address !== config.reportsTo) {
	console.warn('Careful: config.js has another key. Reports sent with that one stay closed.');
}
const privateKey = await openMailbox(mailbox.privateKey);
const topic = await topicOf(mailbox.address);
fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
const seen = new Set(fs.existsSync(SEEN) ? fs.readFileSync(SEEN, 'utf8').split('\n').filter(Boolean) : []);

const found = new Map();
let answered = 0;
await Promise.all((process.env.ETJS_REPORTS_RELAYS?.split(' ') ?? config.rooms.relays).map(async (relay) => {
	try {
		for (const report of await fetchFrom({ relay, topic })) {
			found.set(report.id, report);
		}
		answered++;
	} catch (error) {
		console.warn(`${relay}: ${error.message}`);
	}
}));
if (!answered) {
	console.error('No relay answered. Are you online?');
	process.exit(1);
}

const saved = [];
let junk = 0;
for (const { id, time, content } of [...found.values()].sort((a, b) => a.time - b.time)) {
	if (seen.has(id)) {
		continue;
	}
	const text = content.length <= MAX_CONTENT ? await unseal(content, privateKey) : null;
	let problem = null;
	try {
		problem = JSON.parse(text);
	} catch {}
	if (problem?.etjs !== 'problem report') {
		fs.appendFileSync(SEEN, `${id}\n`);
		junk++;
		continue;
	}
	const sent = new Date(Math.min(time * 1000, Date.now()));
	const file = path.join(OUT, `${new Date(sent - sent.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace(/[T:]/g, '-')}-${id.slice(0, 8)}.json`);
	fs.writeFileSync(file, `${JSON.stringify(problem, null, '\t')}\n`, { mode: 0o600 });
	fs.appendFileSync(SEEN, `${id}\n`);
	saved.push({ file, sent, problem });
}

for (const { file, sent, problem } of saved) {
	const { match, about } = problem;
	console.log(`\n=== ${sent.toLocaleString()} · ${plain(problem.page)}\n${plain(problem.what)}`);
	if (problem.contact) {
		console.log(`Answer to: ${plain(problem.contact)}`);
	}
	console.log(`${plain(about?.browser)} · ${plain(about?.graphics)}`);
	for (const message of Array.isArray(problem.messages) ? problem.messages.slice(-5) : []) {
		console.log(`  ${plain(message).slice(0, 200)}`);
	}
	if (match) {
		console.log(`Match: ${plain(match.format)} on ${plain(match.map)}, ${Object.keys(match.players ?? {}).length} players. Details: node scripts/read-report.mjs ${path.relative(process.cwd(), file)}`);
	}
	console.log(path.relative(process.cwd(), file));
}
console.log(`\n${saved.length} new, ${junk ? `${junk} unreadable, ` : ''}${answered} relays answered.`);
