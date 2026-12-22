import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';

import { fetchFrom, MAX_PACKED, newMailbox, openMailbox, pack, post, seal, topicOf, unseal } from '../../web/public/rooms/mailbox.js';
import { anonymous, describeProblem, fit, withoutAddresses } from '../../web/public/rooms/problem.js';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../../scripts/problem-reports.mjs', import.meta.url));

/** A small Nostr relay that sends at most `page` events at a time. */
async function relay(t, { page = 100, takes = true } = {}) {
	const events = [];
	const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
	await new Promise((resolve) => server.once('listening', resolve));
	server.on('connection', (socket) => socket.on('message', (data) => {
		const [type, first, second] = JSON.parse(data);
		if (type === 'EVENT') {
			takes && events.push(first);
			socket.send(JSON.stringify(['OK', first.id, takes, takes ? '' : 'blocked: no']));
		} else if (type === 'REQ') {
			const { since = 0, until = Infinity, kinds, limit, '#t': [topic] } = second;
			events.filter((e) => kinds.includes(e.kind) && e.tags.some(([k, v]) => k === 't' && v === topic) && e.created_at >= since && e.created_at <= until)
				.sort((a, b) => b.created_at - a.created_at).slice(0, Math.min(limit, page)).forEach((e) => socket.send(JSON.stringify(['EVENT', first, e])));
			socket.send(JSON.stringify(['EOSE', first]));
		}
	}));
	t.after(() => {
		server.clients.forEach((client) => client.terminate());
		server.close();
	});
	return { events, address: `ws://127.0.0.1:${server.address().port}` };
}

const match = (entries = 3) => ({
	etjs: 'match report', role: 'host', map: 'radar', format: '1v1', started: '2026-12-18T10:01:00.000Z', id: 7,
	players: {
		host: { name: '^1Sgt. Ryan', entries: [{ time: 1000, about: { browser: 'Chrome 143.0.0.0' } }, { time: 1500, event: 'WARNING: sgt. ryan lost 192.168.1.20:27960 and fe80::1ff:fe23:4567:890a' }, ...Array.from({ length: entries }, (_, i) => ({ time: 2000 + i * 5000, game: { ping: i, noise: Math.random() } }))] },
		k3jd9: { name: 'Bob', entries: [{ time: 1000, event: 'Bobby met bob' }] },
	},
});

test('only the private key opens a report, and a changed one stays closed', async () => {
	const [mine, other] = await Promise.all([newMailbox(), newMailbox()]);
	const [key, wrong] = await Promise.all([mine, other].map(({ privateKey }) => openMailbox(privateKey)));
	const text = 'the flag is stuck, zażółć 🚩';
	const sealed = await seal(await pack(text), mine.address);
	assert.equal(await unseal(sealed, key), text);
	assert.equal(await unseal(sealed, wrong), null);
	assert.notEqual(sealed, await seal(await pack(text), mine.address), 'never the same twice');
	for (const at of [0, 10, 200, sealed.length - 10]) {
		const letter = sealed[at] === 'A' ? 'B' : 'A';
		assert.equal(await unseal(sealed.slice(0, at) + letter + sealed.slice(at + 1), key), null);
	}
	for (const junk of ['', 'AQ==', '!!', 'A'.repeat(5000)]) {
		assert.equal(await unseal(junk, key), null);
	}
	await assert.rejects(seal(new Uint8Array(MAX_PACKED + 1), mine.address), /too large/);
});

test('sizes are rounded, so they say little about the content', async () => {
	const { address } = await newMailbox();
	const lengths = await Promise.all(['a', 'a longer text about a bug'].map(async (text) => (await seal(await pack(text), address)).length));
	assert.equal(lengths[0], lengths[1]);
});

test('a small file that unpacks to something huge is refused', async () => {
	const mailbox = await newMailbox();
	const packed = await pack('a'.repeat(20 * 1024 * 1024));
	assert.ok(packed.length < MAX_PACKED);
	assert.equal(await unseal(await seal(packed, mailbox.address), await openMailbox(mailbox.privateKey)), null);
});

test('names, addresses and room links are not in a report', () => {
	const problem = describeProblem({
		what: 'See https://patryk-hd.github.io/etjs/room/#abcdefgh23456789 it broke',
		page: 'room, host', about: { browser: 'Chrome/143.0.0.0' }, names: ['Sgt. Ryan', 'Zed'], match: match(),
		messages: ['Error at room/#abcdefgh23456789', 'ERROR: Zed timed out at 10.0.0.1'],
	});
	const text = JSON.stringify(problem);
	for (const secret of [/ryan/i, /"Bob"/, /\bbob\b/i, /k3jd9/, /192\.168/, /10\.0\.0\.1/, /fe80/, /abcdefgh/, /\bZed\b/]) {
		assert.doesNotMatch(text, secret);
	}
	assert.equal(problem.match.players['guest 1'].entries[0].event, 'Bobby met Player 2', 'whole words only');
	assert.equal(problem.match.players.host.entries[1].event, 'WARNING: Player 1 lost [address]:27960 and [address]');
	assert.equal(problem.about.browser, 'Chrome/143.0.0.0');
	assert.equal(withoutAddresses('at 10:42:15, Chrome 143, 2.86.2, assets/room.js:12:5'), 'at 10:42:15, Chrome 143, 2.86.2, assets/room.js:12:5');
	assert.equal('contact' in problem, false);
	const odd = { ...match(), players: { host: { name: '.*(', entries: [{ time: 1, event: 'a .*( b' }] }, x: { name: '', entries: [] } } };
	assert.equal(anonymous(odd).match.players.host.entries[0].event, 'a Player 1 b');
});

test('a long match is cut to fit, keeping its end and the marked moments', async () => {
	const long = match(20_000);
	long.players.host.entries.splice(5000, 0, { time: long.players.host.entries[5000].time, mark: true });
	const { problem, packed } = await fit(describeProblem({ what: 'lag', page: 'room', about: {}, match: long }));
	assert.ok(packed.length <= MAX_PACKED);
	assert.match(problem.match.shortened, /^the last \d+ min$/);
	const { entries } = problem.match.players.host;
	assert.ok(entries[0].about && entries.some((entry) => entry.mark));
	assert.equal(entries.at(-1).time, long.players.host.entries.at(-1).time);
	const small = await fit(describeProblem({ what: 'x', page: 'room', about: {}, match: match() }));
	assert.equal(small.problem.match.shortened, undefined);
});

test('reports reach the relays that take them and are collected once', async (t) => {
	const [good, small, bad] = await Promise.all([relay(t), relay(t, { page: 2 }), relay(t, { takes: false })]);
	const dir = mkdtempSync(join(tmpdir(), 'etjs-problems-'));
	t.after(() => rmSync(dir, { recursive: true }));
	const env = { ...process.env, ETJS_REPORTS_KEY: join(dir, 'home/key.json'), ETJS_REPORTS_DIR: join(dir, 'out'), ETJS_REPORTS_RELAYS: `${good.address} ${small.address} ws://127.0.0.1:1` };
	const { stdout } = await run(process.execPath, [SCRIPT, '--new-key'], { env });
	assert.equal(statSync(env.ETJS_REPORTS_KEY).mode & 0o777, 0o600);
	assert.doesNotMatch(stdout, /"d"/, 'the private key is never shown');
	await assert.rejects(run(process.execPath, [SCRIPT, '--new-key'], { env }), /There is a key already/);
	const { address } = JSON.parse(readFileSync(env.ETJS_REPORTS_KEY, 'utf8'));

	const relays = [good.address, small.address, bad.address, 'ws://127.0.0.1:1'];
	const problem = (what) => describeProblem({ what, page: 'home', about: {}, match: match() });
	const senders = new Set();
	for (let i = 0; i < 5; i++) {
		const { kept, refused } = await post({ address, relays, content: await seal((await fit(problem(`bug ${i} \x1b[31mred`))).packed, address) });
		assert.deepEqual([kept.length, refused.length], [2, 2]);
	}
	small.events.forEach((event, i) => {
		event.created_at += i; // spread them out: a page ends between two
	});
	good.events.forEach((event) => {
		senders.add(event.pubkey);
		assert.doesNotMatch(event.content, /[^A-Za-z0-9+/=]/, 'nothing readable');
	});
	assert.equal(senders.size, 5, 'nothing ties two reports together');
	assert.equal((await fetchFrom({ relay: small.address, topic: await topicOf(address) })).length, 5, 'page after page');
	good.events.push({ ...good.events[0], id: 'f'.repeat(64), content: 'junk' });

	const first = await run(process.execPath, [SCRIPT], { env });
	assert.match(first.stdout, /5 new, 1 unreadable, 2 relays answered/);
	assert.ok(!first.stdout.includes('\x1b'), 'a report cannot control the terminal');
	const files = readdirSync(env.ETJS_REPORTS_DIR).filter((name) => name.endsWith('.json'));
	assert.equal(files.length, 5);
	const reader = await run(process.execPath, [fileURLToPath(new URL('../../scripts/read-report.mjs', import.meta.url)), join(env.ETJS_REPORTS_DIR, files[0]), '--all']);
	assert.match(reader.stdout, /=== Player 1 \(host\)/);
	assert.match((await run(process.execPath, [SCRIPT], { env })).stdout, /0 new, 2 relays answered/);
});
