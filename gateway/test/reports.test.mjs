import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ServerBrowser } from '../src/server-browser.mjs';

const log = { warn: () => {} };
const STATUS = { info: { gamename: 'legacy', mod_version: 'v2.86.2' }, players: [] };

async function reportsFile(t) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'etjs-reports-'));
	t.after(() => fs.rm(dir, { recursive: true }));
	return path.join(dir, 'state', 'incompatible-servers.json');
}
const browser = (file, version = ['v2.86.2']) => new ServerBrowser({ masterList: { servers: new Set() }, version, reportsFile: file, log });

test('reported servers stay reported after a restart', async (t) => {
	const file = await reportsFile(t);
	const first = browser(file);
	await first.loadReports(); // no file yet
	first.flag('1.2.3.4:27960', 'zz_own_cgame');
	first.flag('1.2.3.5:27960', 'legacy_v2.86.2_fork');
	await first.saving;

	const second = browser(file);
	await second.loadReports();
	assert.equal(second.summary('1.2.3.4:27960', STATUS).compatible, false);
	assert.match(second.summary('1.2.3.4:27960', STATUS).reason, /zz_own_cgame/);
	assert.equal(second.summary('1.2.3.5:27960', STATUS).compatible, false);
	assert.equal(second.summary('1.2.3.6:27960', STATUS).compatible, true);
});

test('expired reports and ones for versions added since are dropped', async (t) => {
	const file = await reportsFile(t);
	const first = browser(file);
	first.flag('1.2.3.4:27960', 'zz_own_cgame', -1);
	first.flag('1.2.3.5:27960', 'legacy_v2.86.0');
	first.flag('1.2.3.6:27960', 'legacy_v2.85.0');
	await first.saving;

	const second = browser(file, ['v2.86.2', 'v2.86.0']);
	await second.loadReports();
	assert.deepEqual([...second.flagged.keys()], ['1.2.3.6:27960']);
});

test('a broken reports file is ignored', async (t) => {
	const file = await reportsFile(t);
	await fs.mkdir(path.dirname(file), { recursive: true });
	for (const content of ['{', 'null', '[1]', '{"1.2.3.4:1":null}', '{"1.2.3.4:1":{"pak":5,"until":"x"}}']) {
		await fs.writeFile(file, content);
		const reports = browser(file);
		await reports.loadReports();
		assert.equal(reports.flagged.size, 0, content);
	}
});
