import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCard, fitPixels } from '../../web/public/graphics.js';
import { FORMATS, HOST_COMMANDS, MAPS, VOTES, matchCommands, parseMatch, parsePlayers, playerCommand, refusalFromLog, serverArgs } from '../../web/public/rooms/formats.js';
import { createIdentity, isGenuineOffer } from '../../web/public/rooms/identity.js';
import { createLimiter } from '../../web/public/rooms/limits.js';
import { connectSocket, playerAddress } from '../../web/public/rooms/packets.js';
import { createSigner, fromHex, toHex } from '../../web/public/rooms/schnorr.js';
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
		const signer = createSigner(fromHex(secret));
		assert.equal(toHex(signer.publicKey), pub);
		assert.equal(toHex(await signer.sign(fromHex(message), fromHex(random))), signature);
	}
	assert.throws(() => createSigner(new Uint8Array(32)));
});

test('only the owner of an id can make an offer for it', async () => {
	const [owner, thief] = [await createIdentity(), await createIdentity()];
	const offer = await owner.signOffer('0123456789abcdef', 'v=0 owner');
	assert.ok(await isGenuineOffer(offer));
	assert.ok(!await isGenuineOffer({ ...offer, sdp: 'v=0 thief' }));
	assert.ok(!await isGenuineOffer({ ...offer, attempt: 'fedcba9876543210' }));
	assert.ok(!await isGenuineOffer({ ...await thief.signOffer('0123456789abcdef', 'v=0 thief'), id: owner.id }));
	assert.ok(!await isGenuineOffer({ ...offer, key: `04${'0'.repeat(128)}` }));
	// what pages before 2026-12-22 sent
	assert.ok(!await isGenuineOffer({ id: '0123456789abcdef', attempt: '0123456789abcdef', sdp: 'v=0' }));
	for (const bad of [undefined, 'x', [], {}, { ...offer, id: [offer.id] }, { ...offer, proof: '' }, { ...offer, id: 'x' }]) {
		assert.ok(!await isGenuineOffer(bad));
	}
});

test('a reload keeps the same guest, a damaged memory makes a new one', async () => {
	const first = await createIdentity();
	const again = await createIdentity(JSON.parse(JSON.stringify(first.saved)));
	assert.equal(again.id, first.id);
	assert.ok(await isGenuineOffer(await again.signOffer('0123456789abcdef', 'v=0')));
	for (const damaged of ['x', {}, { ...first.saved, d: 'AAAA' }]) {
		assert.notEqual((await createIdentity(damaged)).id, first.id);
	}
});

test('a flood of packets is cut, a game is not', () => {
	let time = 0;
	const mayPass = createLimiter(() => time);
	let passed = 0;
	for (; time < 10_000; time++) { // 10 000 a second
		for (let i = 0; i < 10; i++) {
			passed += mayPass();
		}
	}
	assert.ok(passed < 6700, String(passed));
	const player = createLimiter(() => time);
	for (let i = 0; i < 2000; i++) { // 125 a second, a second's worth at once
		time += i % 125 ? 0 : 1000;
		assert.ok(player());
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

test('the match is read from the server, if this page knows it', () => {
	assert.deepEqual(parseMatch('match oasis etjs2\n0 10.1.1.1 1 0 x'), { map: 'oasis', format: '2v2' });
	assert.deepEqual(parseMatch('match oasis defaultpublic\n'), { map: 'oasis' });
	for (const other of ['', 'match nomap', 'match /etc/passwd x', '0 10.1.1.1 1 0 x\nmatch oasis etjs2']) {
		assert.deepEqual(parseMatch(other), {});
	}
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
	const text = 'match oasis etjs2\n0 10.1.1.1 1 0 ^1Host\n3 10.1.1.12 3 1 2 10.1.1.1 1 0 x\nnonsense\n';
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
