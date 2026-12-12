import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import http from 'node:http';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { startRelayAgent } from '../../scripts/relay-agent.mjs';
import { Gateway } from '../src/gateway.mjs';
import { Relay } from '../src/relay.mjs';

const OOB = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const BASE_PORT = 40_000 + Math.floor(Math.random() * 20_000);
const quiet = { warn() {}, info() {} };

/** A stand-in ET server: answers getinfo/getstatus and echoes game packets. */
function fakeServer() {
	const udp = dgram.createSocket('udp4');
	udp.on('message', (msg, rinfo) => {
		const text = msg.toString('latin1');
		const reply = text.startsWith('\xff\xff\xff\xffgetinfo ')
			? `infoResponse\n\\challenge\\${text.slice(12).trim()}\\hostname\\test`
			: text.startsWith('\xff\xff\xff\xffgetstatus') ? 'statusResponse\n\\mapname\\oasis' : null;
		udp.send(reply ? Buffer.concat([OOB, Buffer.from(reply)]) : msg, rinfo.port, rinfo.address);
	});
	return new Promise((resolve) => udp.bind(0, '127.0.0.1', () => resolve(udp)));
}

let server;
let relay;
let base;
let gameServer;

before(async () => {
	relay = new Relay({ ports: [BASE_PORT, BASE_PORT + 3], publicHost: '127.0.0.1', maxRoomsPerClient: 2, probeTimeoutMs: 800, log: quiet });
	await relay.start();
	// allowPrivate off: the gateway may reach the room, but nothing else local
	const gateway = new Gateway({ policy: 'master', allowPrivate: false, relay, log: quiet });
	server = http.createServer((_req, res) => res.end());
	server.on('upgrade', (req, socket, head) => {
		if (!relay.handleUpgrade(req, socket, head) && !gateway.handleUpgrade(req, socket, head)) {
			socket.destroy();
		}
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	gameServer = await fakeServer();
});

after(() => {
	relay.close();
	server.close();
	gameServer.close();
});

function openRoom(serverPort) {
	const agent = startRelayAgent({ relayUrl: base, serverPort });
	return new Promise((resolve, reject) => {
		agent.once('room', ({ addr }) => resolve({ agent, addr }));
		agent.once('error', (message) => {
			agent.stop();
			reject(new Error(message));
		});
	});
}

function udpQuery(port, payload, count = 1, waitMs = 600) {
	const udp = dgram.createSocket('udp4');
	const replies = [];
	udp.on('message', (msg) => replies.push(msg.toString('latin1')));
	for (let i = 0; i < count; i++) {
		udp.send(payload, port, '127.0.0.1');
	}
	return new Promise((resolve) => setTimeout(() => {
		udp.close();
		resolve(replies);
	}, waitMs));
}

test('a room carries desktop UDP players to the server behind the agent', async () => {
	const { agent, addr } = await openRoom(gameServer.address().port);
	try {
		const port = Number(addr.split(':')[1]);
		assert.ok(port >= BASE_PORT && port <= BASE_PORT + 3);
		const [reply] = await udpQuery(port, Buffer.concat([OOB, Buffer.from('getstatus')]));
		assert.match(reply, /statusResponse/);
		// game packets pass both ways
		const [echo] = await udpQuery(port, Buffer.from('game packet'));
		assert.equal(echo, 'game packet');
	} finally {
		agent.stop();
	}
});

test('browser players reach a room through the gateway', async () => {
	const { agent, addr } = await openRoom(gameServer.address().port);
	try {
		const ws = new WebSocket(`${base.replace('http', 'ws')}/udp/${addr.replace(':', '/')}`, ['binary'], { origin: base });
		await new Promise((resolve, reject) => {
			ws.once('open', resolve);
			ws.once('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
		});
		const reply = await new Promise((resolve) => {
			ws.once('message', (data) => resolve(Buffer.from(data).toString('latin1')));
			ws.send(Buffer.concat([OOB, Buffer.from('getstatus')]));
		});
		assert.match(reply, /statusResponse/);
		ws.close();
	} finally {
		agent.stop();
	}
});

test('the gateway still refuses other local ports', async () => {
	const ws = new WebSocket(`${base.replace('http', 'ws')}/udp/127.0.0.1/${gameServer.address().port}`, ['binary'], { origin: base });
	const status = await new Promise((resolve) => {
		ws.once('open', () => resolve(101));
		ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
	});
	assert.equal(status, 403);
});

test('out-of-band queries are limited per player', async () => {
	const { agent, addr } = await openRoom(gameServer.address().port);
	try {
		const replies = await udpQuery(Number(addr.split(':')[1]), Buffer.concat([OOB, Buffer.from('getstatus')]), 40);
		assert.ok(replies.length <= 10, `${replies.length} replies`);
		assert.ok(replies.length >= 1);
	} finally {
		agent.stop();
	}
});

test('no room without an ET server behind the agent', async () => {
	const silent = dgram.createSocket('udp4');
	await new Promise((resolve) => silent.bind(0, '127.0.0.1', resolve));
	try {
		await assert.rejects(openRoom(silent.address().port), /no ET server answered/);
	} finally {
		silent.close();
	}
});

test('web pages cannot open rooms, and rooms per address are capped', async () => {
	const statusOf = (headers) => new Promise((resolve) => {
		const ws = new WebSocket(`${base.replace('http', 'ws')}/host`, headers);
		ws.once('open', () => {
			resolve(101);
			ws.close();
		});
		ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
	});
	assert.equal(await statusOf({ origin: 'https://evil.example' }), 403);

	const first = await openRoom(gameServer.address().port);
	const second = await openRoom(gameServer.address().port);
	try {
		assert.equal(await statusOf({}), 429);
	} finally {
		first.agent.stop();
		second.agent.stop();
	}
});
