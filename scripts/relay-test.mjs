#!/usr/bin/env node
// Which relays pass a room's messages on, and how fast. Checks the ones in
// web/public/config.js, or the addresses given.
//   node scripts/relay-test.mjs [wss://relay ...]
import { config } from '../web/public/config.js';
import { meet } from '../web/public/rooms/meeting.js';
import { newCode } from '../web/public/rooms/secret.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const relays = process.argv.length > 2 ? process.argv.slice(2) : config.rooms.relays;
await Promise.all(relays.map(async (relay) => {
	const code = newCode();
	const times = [];
	let open = 0;
	const join = (onMessage) => meet({ code, relays: [relay], onMessage, onRelays: (n) => { open += n; } });
	const a = await join(({ sent }) => times.push(performance.now() - sent));
	const b = await join(() => {});
	for (let tries = 0; open < 2 && tries < 50; tries++) {
		await sleep(100);
	}
	await sleep(700); // the relay has to take the subscription first
	for (let n = 0; n < 5 && open >= 2; n++) {
		await b.send({ sent: performance.now(), padding: 'x'.repeat(3000) });
		await sleep(500);
	}
	await sleep(1500);
	console.log(relay.padEnd(36), open < 2 ? 'no connection' : `${times.length} of 5 arrived`, times.length ? `${Math.round(times.sort((x, y) => x - y)[times.length >> 1])} ms` : '');
	a.close();
	b.close();
}));
process.exit(0);
