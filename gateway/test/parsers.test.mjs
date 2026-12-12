import assert from 'node:assert/strict';
import test from 'node:test';
import { parseServerList, parseServerListPacket, parseTarget } from '../src/gateway.mjs';
import { parseInfoString, parseStatusResponse } from '../src/server-browser.mjs';

const OOB = Buffer.from([0xff, 0xff, 0xff, 0xff]);

test('parseTarget accepts /udp/<host>/<port> only', () => {
	assert.deepEqual(parseTarget('/udp/1.2.3.4/27960'), { host: '1.2.3.4', port: 27960 });
	assert.equal(parseTarget('/udp/1.2.3.4/0'), null);
	assert.equal(parseTarget('/other/1.2.3.4/27960'), null);
});

test('parseServerList reads 7-byte entries until EOT', () => {
	const body = Buffer.concat([
		OOB,
		Buffer.from('getserversResponse'),
		Buffer.from([0x5c, 85, 190, 107, 14, 0x6d, 0x38]),
		Buffer.from('\\EOT\0\0\0'),
	]);
	assert.deepEqual(parseServerList(body), ['85.190.107.14:27960']);
});

test('parseServerListPacket tells the last packet of a list', () => {
	const head = Buffer.concat([OOB, Buffer.from('getserversResponse')]);
	// a server whose address bytes spell "EOT" (69.79.84.x) is not the end
	const tricky = Buffer.from([0x5c, 69, 79, 84, 7, 0x6d, 0x38]);
	const middle = parseServerListPacket(Buffer.concat([head, tricky]));
	assert.equal(middle.ended, false);
	assert.deepEqual(middle.servers, ['69.79.84.7:27960']);
	const last = parseServerListPacket(Buffer.concat([head, tricky, Buffer.from('\\EOT\0\0\0')]));
	assert.equal(last.ended, true);
	assert.deepEqual(last.servers, ['69.79.84.7:27960']);
	// master.etlegacy.com ends with a single zero byte
	assert.equal(parseServerListPacket(Buffer.concat([head, tricky, Buffer.from('\\EOT\0')])).ended, true);
	assert.equal(parseServerListPacket(Buffer.concat([head, tricky, Buffer.from('\\EOT')])).ended, true);
	assert.equal(parseServerListPacket(Buffer.from('junk')).ended, false);
});

test('parseInfoString lower-cases keys', () => {
	assert.deepEqual({ ...parseInfoString('\\sv_hostname\\^1Red\\MapName\\oasis') }, { sv_hostname: '^1Red', mapname: 'oasis' });
});

test('parseStatusResponse reads info and players', () => {
	const packet = Buffer.concat([OOB, Buffer.from('statusResponse\n\\gamename\\legacy\\mod_version\\v2.86.2\n12 48 "Player"\n0 0 "[BOT]Bot"\n')]);
	const status = parseStatusResponse(packet);
	assert.equal(status.info.gamename, 'legacy');
	assert.deepEqual(status.players.map((p) => p.ping), [48, 0]);
});
