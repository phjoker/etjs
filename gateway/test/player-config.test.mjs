import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { decode, installConfigs, readConfigs, RULES } from '../../web/public/player-config.js';

const cfg = (text, name = 'autoexec.cfg') => ({ name, text });
const lines = (result, name = 'autoexec.cfg') => result.files.find((file) => file.name === name).text.trim().split('\n');

test('binds, scripts and settings pass unchanged', () => {
	const mine = ['unbindall', 'bind w "+forward"', 'bind MOUSE2 "weapalt; wait 5; +zoom"', 'set zoom "vstr in"', 'seta in "sensitivity 2; cg_fov 90; set zoom vstr out"', 'seta cg_crosshairSize "32"', 'vstr zoom'];
	const result = readConfigs([cfg(mine.join('\r\n'))]);
	assert.deepEqual(lines(result), mine);
	assert.deepEqual([result.commands, result.leftOut, result.missing, result.outside], [mine.length, [], [], []]);
});

test('comments go, but not a // inside quotes; ; splits commands', () => {
	const result = readConfigs([cfg('// my config\nbind x "say http://a.b" // chat\n/* old\nbind y "kill" */ bind z "kill"; bind q "+leanleft"')]);
	assert.deepEqual(lines(result), ['bind x "say http://a.b"', 'bind z "kill"', 'bind q "+leanleft"']);
});

test('settings without "set" get one: the engine does not know them all yet', () => {
	assert.deepEqual(lines(readConfigs([cfg('sensitivity 3.5\ncg_fov 100\nCG_DRAWGUN "0"')])), ['seta sensitivity 3.5', 'seta cg_fov 100', 'seta CG_DRAWGUN "0"']);
});

test('what the browser or the room decides is left out and named', () => {
	const result = readConfigs([cfg('seta r_mode 4\nset R_FULLSCREEN 1\nseta s_khz 44\nseta s_volume 0.5\nrate 25000\nset cl_timenudge -20\nseta com_hunkMegs 512\nname Bob\nconnect 1.2.3.4\nvid_restart; quit\nseta r_gamma 1.4')]);
	assert.deepEqual(lines(result), ['seta s_volume 0.5', 'seta r_gamma 1.4']);
	assert.deepEqual(result.leftOut, ['r_mode', 'r_fullscreen', 's_khz', 'rate', 'cl_timenudge', 'com_hunkmegs', 'name', 'connect', 'vid_restart', 'quit']);
});

test('settings outside the competition rules are named, the last value counts', () => {
	const { outside } = readConfigs([cfg('cg_fov 140\nseta m_pitch 0.01\nseta m_yaw 0.022\nseta r_flares 5\nseta r_flares 1')]);
	assert.deepEqual(outside.map(({ name, value }) => [name, value]), [['cg_fov', '140'], ['m_pitch', '0.01']]);
	assert.equal(outside[0].allowed, '75 to 130');
});

test('files that call each other', () => {
	const result = readConfigs([cfg('exec configs/Medic.cfg\nexec gone.cfg\nbind F9 "exec scripts\\\\NIGHT; vstr x"'), cfg('bind 5 "kill"', 'MEDIC.cfg'), cfg('r_gamma 2', 'night.cfg'), cfg('bind 6 "x"', 'autoexec_axis.cfg')]);
	assert.deepEqual(lines(result), ['exec medic.cfg', 'bind F9 "exec night.cfg; vstr x"']);
	assert.deepEqual(result.missing, ['gone.cfg']);
	assert.deepEqual(result.files.map(({ name }) => name).sort(), ['autoexec.cfg', 'autoexec_axis.cfg', 'medic.cfg', 'night.cfg']);
});

test('without an autoexec.cfg the chosen files run at the start, except those for later', () => {
	assert.deepEqual(lines(readConfigs([cfg('bind a "x"', 'bob.cfg'), cfg('bind b "x"', 'autoexec_medic.cfg')])), ['exec bob.cfg']);
	assert.deepEqual(lines(readConfigs([cfg('exec b.cfg', 'a.cfg'), cfg('bind b "x"', 'b.cfg')])), ['exec a.cfg']);
});

test("the engine's own files are not replaced", () => {
	const result = readConfigs([cfg('bind a "x"', 'etconfig.cfg'), cfg('exec etconfig.cfg\nbind b "y"'), cfg('bind c "z"', '../../default.cfg')]);
	assert.deepEqual(result.files.map(({ name }) => name).sort(), ['autoexec.cfg', 'my_default.cfg', 'my_etconfig.cfg']);
	assert.equal(lines(result)[0], 'exec my_etconfig.cfg');
	assert.ok(lines(result).includes('bind b "y"'));
});

test('old files from before UTF-8', () => {
	assert.equal(decode(new Uint8Array([0x67, 0x72, 0xfc, 0xdf])), 'grüß');
	assert.equal(decode(new TextEncoder().encode('grüß')), 'grüß');
});

/** The few calls of the engine's filesystem that are used. */
function pretendFS(files) {
	return {
		files,
		mkdirTree() {},
		readdir: (folder) => ['.', '..', ...new Set(Object.keys(files).filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1).split('/')[0]))],
		stat: (path) => ({ mode: !(path in files) }),
		isDir: (mode) => mode,
		readFile: (path) => files[path],
		writeFile: (path, text) => { files[path] = text; },
		unlink: (path) => { delete files[path]; },
		rename: (from, to) => { files[to] = files[from]; delete files[from]; },
		analyzePath: (path) => ({ exists: path in files }),
	};
}

test('after a config is removed everything is as before it', () => {
	const own = '/home/legacy/autoexec.cfg';
	const saved = '/home/legacy/profiles/etjs/etconfig.cfg';
	const before = { [own]: 'made in the console', '/home/legacy/other.cfg': 'x', [saved]: 'bind w "+forward"' };
	const FS = pretendFS({ ...before });
	installConfigs(FS, [cfg('unbindall'), cfg('bind b "x"', 'autoexec_axis.cfg')]);
	FS.files[saved] = 'unbindall'; // the game saves what the config did
	installConfigs(FS, [cfg('bind c "x"')]);
	assert.match(FS.files[own], /bind c "x"/);
	assert.ok(!('/home/legacy/autoexec_axis.cfg' in FS.files));
	assert.equal(FS.files[saved], 'unbindall', 'another config keeps the settings');
	installConfigs(FS, []);
	assert.deepEqual(FS.files, before);
	installConfigs(FS, []);
	assert.deepEqual(FS.files, before);
});

test('a new player who removes a config starts with the defaults', () => {
	const FS = pretendFS({});
	installConfigs(FS, [cfg('unbindall')]);
	FS.files['/home/legacy/etconfig.cfg'] = 'unbindall';
	installConfigs(FS, []);
	assert.deepEqual(FS.files, {});
});

const rulesFile = new URL('../../engine/etlegacy/etmain/configs/legacy6.config', import.meta.url);
test('the limits are those of the competition rules', { skip: !fs.existsSync(rulesFile) }, () => {
	const told = [...fs.readFileSync(rulesFile, 'utf8').matchAll(/sv_cvar (\S+) (EQ|IN|OUT|GE) (\S+?)(?: (\S+?))?"/g)];
	for (const [name, rule] of Object.entries(RULES)) {
		const [, , mode, low, high] = told.find((one) => one[1].toLowerCase() === name);
		const [a, b] = [Number(low), Number(high)];
		const [good, bad] = { EQ: [[a], [a + 1, a - 1]], IN: [[a, b], [a - 0.01, b + 0.01]], OUT: [[a, b], [0]], GE: [[a, a + 1], [a - 1]] }[mode];
		good.forEach((value) => assert.ok(rule.allows(value), `${name} ${value}`));
		bad.forEach((value) => assert.ok(!rule.allows(value), `${name} ${value}`));
	}
});
