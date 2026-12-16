import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cleanEntry, createMeter, describeRoute } from '../../web/public/rooms/report.js';

test('entries from other players keep only small, plain values', () => {
	assert.deepEqual(cleanEntry({ time: 5, game: { ping: 20 }, hidden: true }), { time: 5, game: { ping: 20 }, hidden: true });
	assert.equal(cleanEntry({ game: {} }), null, 'no time');
	assert.equal(cleanEntry('text'), null);
	assert.equal(cleanEntry([{ time: 1 }]), null);
	const big = cleanEntry({ time: 1, event: 'x'.repeat(5000), a: { b: { c: { d: 1 } } }, list: [1, 2], bad: Infinity });
	assert.equal(big.event.length, 300);
	assert.deepEqual(big.a, { b: null }, 'nothing deep');
	assert.equal(big.list, null);
	assert.equal(big.bad, 0);
	const many = cleanEntry({ time: 1, ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i])) });
	assert.equal(Object.keys(many).length, 40);
	assert.equal(Object.getPrototypeOf(cleanEntry(JSON.parse('{"time":1,"__proto__":{"x":1}}'))), Object.prototype);
});

test('the meter counts packets and starts over after each look', () => {
	const meter = createMeter();
	meter.received(100);
	meter.received(50);
	meter.sent(true);
	meter.sent(false);
	const first = meter.take();
	assert.deepEqual([first.received, first.bytes, first.sent, first.dropped], [2, 150, 1, 1]);
	assert.deepEqual(meter.take(), { received: 0, bytes: 0, sent: 0, dropped: 0, gap50: 0, gap95: 0, gapMax: 0 });
});

test('the route says what kind it is, never an address', async () => {
	const stats = new Map([
		['p', { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.0213, localCandidateId: 'a', remoteCandidateId: 'b' }],
		['a', { candidateType: 'host', protocol: 'udp', address: '192.0.2.1' }],
		['b', { candidateType: 'srflx', protocol: 'udp', address: '192.0.2.2' }],
	]);
	const route = await describeRoute({ getStats: async () => stats });
	assert.deepEqual(route, { rtt: 21, route: 'host-srflx udp' });
	assert.deepEqual(await describeRoute(null), {});
});

test('the reader shows what stands out, without control characters', () => {
	const folder = mkdtempSync(join(tmpdir(), 'etjs-report-'));
	try {
		const game = { playing: 1, ping: 30, pictures: 300, latePictures: 0, longestGap: 18, work: 2, screen: 60, inMatch: 300, waiting: 0, updates: 200, lost: 0, held: 8 };
		const net = { gap50: 25, gap95: 30, gapMax: 40, dropped: 0, rtt: 20, route: 'host-host udp' };
		const file = join(folder, 'report.json');
		writeFileSync(file, JSON.stringify({ map: 'radar', format: '1v1', role: 'host', started: 'now', players: { x: { name: 'A\u001b[2J', entries: [
			{ time: 1000, game, net, size: '1x1' },
			{ time: 6000, game: { ...game, waiting: 30 }, net, size: '1x1' },
			{ time: 7000, mark: true },
		] } } }));
		const reader = fileURLToPath(new URL('../../scripts/read-report.mjs', import.meta.url));
		const output = execFileSync(process.execPath, [reader, file], { encoding: 'utf8' });
		assert.match(output, /others frozen 10%/);
		assert.match(output, /marked lag here/);
		assert.match(output, /\(2 of 3 rows\)/);
		assert.ok(!output.includes('\u001b'));
	} finally {
		rmSync(folder, { recursive: true });
	}
});
