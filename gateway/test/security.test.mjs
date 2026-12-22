import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { validateTarget } from '../src/download-proxy.mjs';
import { clientAddressOf, clientKey, Gateway, isPrivateIPv4, parseTarget, sameHostOrigin } from '../src/gateway.mjs';
import { Relay } from '../src/relay.mjs';
import { parseStatusResponse } from '../src/server-browser.mjs';
import { isValidServerAddress, sanitizeName } from '../../web/public/args.js';

test('isPrivateIPv4 blocks internal and reserved ranges', () => {
	for (const ip of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
		'192.0.0.8', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '255.255.255.255',
		'not-an-ip', '', '1.2.3']) {
		assert.equal(isPrivateIPv4(ip), true, ip);
	}
	for (const ip of ['1.1.1.1', '85.190.107.14', '172.32.0.1', '100.128.0.1', '192.169.0.1', '198.20.0.1']) {
		assert.equal(isPrivateIPv4(ip), false, ip);
	}
});

test('parseTarget never throws on malformed input', () => {
	assert.equal(parseTarget('/udp/%E0%A4%A/27960'), null);
	assert.equal(parseTarget('/udp/a b/27960'), null);
	assert.equal(parseTarget('/udp/1.2.3.4/99999'), null);
	assert.equal(parseTarget('/udp/../27960'), null);
	assert.deepEqual(parseTarget('/udp/Example.COM/27960'), { host: 'example.com', port: 27960 });
});

test('sameHostOrigin only accepts pages from the gateway host', () => {
	const req = { headers: { host: 'etjs.example:8080' } };
	assert.equal(sameHostOrigin('http://etjs.example:8080', req), true);
	assert.equal(sameHostOrigin('https://evil.example', req), false);
	assert.equal(sameHostOrigin('', req), false);
	assert.equal(sameHostOrigin('null', req), false);
});

test('clientAddressOf only trusts X-Forwarded-For when told to', () => {
	const req = { headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1' }, socket: { remoteAddress: '10.0.0.1' } };
	assert.equal(clientAddressOf(req), '10.0.0.1');
	assert.equal(clientAddressOf(req, true), '9.9.9.9');
	assert.equal(clientAddressOf({ headers: { 'x-forwarded-for': 'junk' }, socket: { remoteAddress: '10.0.0.1' } }, true), '10.0.0.1');
});

test('download proxy only accepts pk3 URLs on web ports', () => {
	assert.ok(validateTarget('http://fastdl.example/legacy/map.pk3'));
	assert.ok(validateTarget('https://fastdl.example:8443/etmain/MAP.PK3'));
	for (const url of ['ftp://x/a.pk3', 'http://x/a.zip', 'http://user:pw@x/a.pk3', 'http://x:22/a.pk3', 'http://x:25/a.pk3',
		'http://[::1]/a.pk3', 'file:///etc/a.pk3', '', null, `http://x/${'a'.repeat(3000)}.pk3`]) {
		assert.equal(validateTarget(url), null, String(url));
	}
});

test('status parsing caps fields and players', () => {
	const many = Array.from({ length: 500 }, (_, i) => `${i} 50 "p${i}"`).join('\n');
	const packet = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from(`statusResponse\n\\sv_hostname\\${'x'.repeat(5000)}\n${many}\n`)]);
	const status = parseStatusResponse(packet);
	assert.equal(status.info.sv_hostname.length, 128);
	assert.equal(status.players.length, 128);
	assert.equal(Object.getPrototypeOf(status.info), null);
});

test('player names cannot inject engine commands', () => {
	assert.equal(sanitizeName('Sgt. Ryan'), 'Sgt. Ryan');
	assert.equal(sanitizeName('^1Red^7Baron'), '^1Red^7Baron');
	assert.equal(sanitizeName('x +rcon quit'), 'x rcon quit');
	assert.equal(sanitizeName('a;quit'), 'aquit');
	assert.equal(sanitizeName('"a"\n\\b'), 'ab');
	assert.equal(sanitizeName('x'.repeat(80)).length, 35);
	assert.equal(sanitizeName(undefined), '');
});

test('server addresses are plain host[:port]', () => {
	for (const ok of ['1.2.3.4', '1.2.3.4:27960', 'et.example.com', 'et.example.com:27961', 'localhost:1']) {
		assert.equal(isValidServerAddress(ok), true, ok);
	}
	for (const bad of ['1.2.3.4;quit', '1.2.3.4 +bind', '1.2.3.4:0', '1.2.3.4:65536', '256.1.1.1:27960', '', 'a"b', 'host:port', '-x.com', 'a..b']) {
		assert.equal(isValidServerAddress(bad), false, bad);
	}
});

test('one client cannot dodge the limits with other ways to write its address', () => {
	assert.equal(clientKey('::ffff:9.9.9.9'), '9.9.9.9');
	assert.equal(clientKey('9.9.9.9'), '9.9.9.9');
	const home = clientKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
	assert.equal(home, '2001:db8:1:2::/64');
	assert.equal(clientKey('2001:DB8:1:2::1'), home);
	assert.equal(clientKey('2001:0db8:0001:0002::5'), home);
	assert.notEqual(clientKey('2001:db8:1:3::1'), home);
	assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
	assert.equal(clientKey('::1'), '0:0:0:0::/64');
	assert.equal(clientKey('64:ff9b::1.2.3.4'), '64:ff9b:0:0::/64');
	assert.equal(clientKey(''), '');
});

/** Send a raw request, wait for the answer, and hang up. */
function knock(port, lines, after = Buffer.alloc(0)) {
	return new Promise((resolve) => {
		const socket = net.connect(port, '127.0.0.1', () => socket.write(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`), after])));
		let answer = '';
		socket.on('data', (data) => {
			answer += data.toString('latin1');
		});
		socket.on('error', () => {});
		socket.on('close', () => resolve(answer));
		setTimeout(() => socket.destroy(), 300);
	});
}
const asWebSocket = (port, path, key) => [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Connection: Upgrade', 'Upgrade: websocket',
	'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${key}`];
const KEY = 'AAAAAAAAAAAAAAAAAAAAAA==';
const BROKEN_FRAME = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const quiet = { warn() {}, info() {} };

async function listen(t, handler) {
	const server = http.createServer();
	t.after(() => {
		handler.close();
		server.close();
		server.closeAllConnections();
	});
	server.on('upgrade', (req, socket, head) => handler.handleUpgrade(req, socket, head));
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return server;
}

test('the gateway gives a place back after a broken WebSocket request', async (t) => {
	const gateway = new Gateway({ policy: 'any', allowPrivate: true, maxSocketsPerClient: 2, log: quiet });
	const server = await listen(t, gateway);
	const { port } = server.address();
	const from = `Origin: http://127.0.0.1:${port}`;
	for (let i = 0; i < 4; i++) {
		assert.match(await knock(port, [...asWebSocket(port, '/udp/127.0.0.1/9', 'broken'), from]), /^HTTP\/1.1 400/);
	}
	assert.equal(gateway.total, 0);
	assert.match(await knock(port, [...asWebSocket(port, '/udp/127.0.0.1/9', KEY), from], BROKEN_FRAME), /^HTTP\/1.1 101/);
	assert.equal(gateway.total, 0);
});

test('the relay survives broken agents and counts rooms that are still opening', async (t) => {
	const first = 41_000 + Math.floor(Math.random() * 15_000);
	const relay = new Relay({ ports: [first, first + 5], publicHost: '127.0.0.1', maxRoomsPerClient: 2, probeTimeoutMs: 100, log: quiet });
	await relay.start();
	const server = await listen(t, relay);
	const { port } = server.address();
	assert.match(await knock(port, asWebSocket(port, '/host', KEY), BROKEN_FRAME), /^HTTP\/1.1 101/);
	assert.equal(relay.rooms.size + relay.opening.size, 0);
	// no game server behind them: every room is closed again
	const answers = await Promise.all(Array.from({ length: 5 }, () => knock(port, asWebSocket(port, '/host', KEY))));
	assert.equal(answers.filter((answer) => answer.startsWith('HTTP/1.1 101')).length, 2);
	assert.equal(answers.filter((answer) => answer.startsWith('HTTP/1.1 429')).length, 3);
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(relay.rooms.size + relay.opening.size, 0);
});
