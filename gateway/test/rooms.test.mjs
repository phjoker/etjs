import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCard, fitPixels } from '../../web/public/graphics.js';
import { FORMATS, HOST_COMMANDS, MAPS, VOTES, matchCommands, matchFromLog, parsePlayers, playerCommand, refusalFromLog, serverArgs } from '../../web/public/rooms/formats.js';
import { connectSocket, playerAddress } from '../../web/public/rooms/packets.js';
import { fromHex, publicKey, sign, toHex } from '../../web/public/rooms/schnorr.js';
import { codeFromHash, newCode, openSecret } from '../../web/public/rooms/secret.js';

// from BIP-340's test-vectors.csv
const VECTORS = [
	['0000000000000000000000000000000000000000000000000000000000000003',
		'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
		'0000000000000000000000000000000000000000000000000000000000000000',
		'0000000000000000000000000000000000000000000000000000000000000000',
		'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0'],
	['b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef',
		'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659',
		'0000000000000000000000000000000000000000000000000000000000000001',
		'243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89',
		'6896bd60eeae296db48a229ff71dfe071bde413e6d43f917dc8dcf8c78de33418906d11ac976abccb20b091292bff4ea897efcb639ea871cfa95f6de339e4b0a'],
];

test('signatures match the BIP-340 test vectors', async () => {
	for (const [secret, pub, random, message, signature] of VECTORS) {
		assert.equal(toHex(publicKey(fromHex(secret))), pub);
		assert.equal(toHex(await sign(fromHex(message), fromHex(secret), fromHex(random))), signature);
	}
});

test('room codes survive the trip through a link', () => {
	const code = newCode();
	assert.equal(codeFromHash(`#${code}`), code);
	assert.equal(codeFromHash(`#${code.toUpperCase()}`), code);
	assert.notEqual(newCode(), code);
	for (const bad of ['', '#', '#short', `#${code}x`, '#<script>alert(1)', '#0000000000000000']) {
		assert.equal(codeFromHash(bad), '');
	}
});

test('only the same room code can read a message', async () => {
	const room = await openSecret(newCode());
	const other = await openSecret(newCode());
	const sealed = await room.seal({ hello: 'żółw' });
	assert.deepEqual(await room.open(sealed), { hello: 'żółw' });
	assert.equal(await other.open(sealed), null);
	assert.equal(await room.open('not base64!'), null);
	assert.notEqual(room.topic, other.topic);
});

test('a copied message is not read twice', async () => {
	const code = newCode();
	const [guest, host] = [await openSecret(code), await openSecret(code)];
	const sealed = await guest.seal({ offer: 1 });
	assert.deepEqual(await host.open(sealed), { offer: 1 });
	assert.equal(await host.open(sealed), null);
	assert.equal(await host.open(` ${sealed}\n`), null);
	assert.deepEqual(await host.open(await guest.seal({ offer: 1 })), { offer: 1 });
});

test('a changed message is not read', async () => {
	const room = await openSecret(newCode());
	const bytes = Buffer.from(await room.seal({ offer: 1 }), 'base64');
	bytes[bytes.length - 1] ^= 1;
	assert.equal(await room.open(bytes.toString('base64')), null);
});

test('only known maps and formats reach the server', () => {
	for (const { id: format, rules } of FORMATS) {
		for (const { id: map } of MAPS) {
			const args = serverArgs({ map, format });
			assert.deepEqual(args.slice(-2), ['+map', map]);
			assert.equal(args[args.indexOf('g_customConfig') + 1], rules);
			assert.deepEqual(matchCommands({ map, format }), [`set g_customConfig ${rules}`, `map ${map}`]);
		}
	}
	const evil = { map: 'oasis;quit', format: '3v3; rcon' };
	assert.deepEqual(matchCommands(evil), ['set g_customConfig etjs3', 'map radar']);
	assert.ok(!serverArgs(evil).some((arg) => arg.includes(';')));
});

test('a vote that changes the match is seen in the server log', () => {
	assert.deepEqual(matchFromLog('\x1b[0m   39625 Server: oasis\n'), { map: 'oasis' });
	assert.deepEqual(matchFromLog('    175 Config name is: ^1etjs ^7rooms ^22on2'), { format: '2v2' });
	assert.deepEqual(matchFromLog('   39625 say: Guest: Server: oasis'), {});
	assert.deepEqual(matchFromLog('say: Guest: Config name is: etjs rooms 6on6'), {});
	assert.deepEqual(matchFromLog('Server: /etc/passwd'), {});
});

test('every map can be voted for', () => {
	for (const { id } of MAPS) {
		assert.ok(VOTES.some(({ command }) => command === `callvote map ${id}`));
	}
});

test('slow graphics are recognised', () => {
	const cards = {
		'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)': 'card',
		'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)': 'card',
		'ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'card',
		'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)': 'card',
		'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00003EA0) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'built-in',
		'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)': 'built-in',
		'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)': 'software',
	};
	for (const [name, kind] of Object.entries(cards)) {
		assert.equal(describeCard(name), kind, name);
	}
});

test('a smaller picture keeps the shape of the window', () => {
	assert.deepEqual(fitPixels(1920, 1080, 1920 * 1080), [1920, 1080]);
	const [width, height] = fitPixels(3840, 2160, 1280 * 720);
	assert.deepEqual([width, height], [1280, 720]);
});

test('the referee can only send known commands about a real slot', () => {
	assert.equal(playerCommand('mute', 3), 'ref mute 3');
	assert.equal(playerCommand('kick', 0), 'clientkick 0');
	for (const [action, slot] of [['mute', '3; quit'], ['mute', -1], ['mute', 64], ['mute', 1.5], ['constructor', 1], ['quit', 1], ['__proto__', 1]]) {
		assert.equal(playerCommand(action, slot), '');
	}
	assert.ok(Object.values(HOST_COMMANDS).every((command) => /^[a-z_ ]+$/.test(command)));
});

test('the host is the referee of their own server', () => {
	const args = serverArgs({ map: 'radar', format: '1v1' });
	assert.equal(args[args.indexOf('g_hostAddress') + 1], playerAddress(0));
});

test('the list of players survives any name', () => {
	const text = '0 10.1.1.1 1 0 ^1Host\n3 10.1.1.12 3 1 2 10.1.1.1 1 0 x\nnonsense\n';
	assert.deepEqual(parsePlayers(text), [
		{ slot: 0, address: '10.1.1.1', team: 'axis', muted: false, name: 'Host' },
		{ slot: 3, address: '10.1.1.12', team: 'spectator', muted: true, name: '2 10.1.1.1 1 0 x' },
	]);
	assert.deepEqual(parsePlayers(''), []);
});

test('a flood of packets is dropped, not collected', () => {
	const queue = [];
	const Module = { SOCKFS: { websocket_sock_ops: {} } };
	const receive = connectSocket(Module, () => {});
	Module.SOCKFS.websocket_sock_ops.bind({ recv_queue: queue }, '0.0.0.0', 27960);
	receive('10.1.1.2', new Uint8Array(60_000));
	assert.equal(queue.length, 0);
	for (let i = 0; i < 5000; i++) {
		receive('10.1.1.2', new Uint8Array(10));
	}
	assert.equal(queue.length, 2048);
});

test('the host is told why the server refused', () => {
	assert.match(refusalFromLog("  106925 Command not available - match isn't in progress!"), /while a round/);
	assert.equal(refusalFromLog('125950 The match is already ^1PAUSED!'), 'The match is already PAUSED!');
	assert.equal(refusalFromLog('say: Guest: The match is already PAUSED!'), '');
});
