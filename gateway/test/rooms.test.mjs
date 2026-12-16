import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCard, fitPixels } from '../../web/public/graphics.js';
import { FORMATS, MAPS, VOTES, matchCommands, matchFromLog, serverArgs } from '../../web/public/rooms/formats.js';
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
	assert.deepEqual(matchFromLog('Config: ^1etjs ^7rooms ^22on2^7 loaded'), { format: '2v2' });
	assert.deepEqual(matchFromLog('Guest: Server: not a map'), {});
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
