// A player's own .cfg files: autoexec.cfg and whatever it uses, as in the
// desktop game. The page keeps them as they are; what the engine gets is
// checked here. Binds, scripts and the look of the game pass. What the browser
// or the room decides (window, sound output, network) is left out, and so is
// every command that is not a setting.

const KEY = 'etjs.configs';
const FOLDER = '/home/legacy'; // etjs.js mounts /home: files there stay in this browser
const MARK = '// from the files chosen on the etjs room page: do not edit, they are written anew at every start\n';
/** Together: the engine's buffer for commands holds 128 KB. */
export const MAX_SIZE = 100 * 1024;

const COMMANDS = new Set(['bind', 'unbind', 'unbindall', 'set', 'seta', 'setu', 'vstr', 'echo', 'wait']);
const SETTERS = new Set(['set', 'seta', 'setu']);
// settings are often written without "set", which only works for those the engine knows already
const SETTING = /^((cg|cl|r|s|m|ui|con|in|com|net|demo|sv|g)_\w+|sensitivity|name|rate|snaps|handicap|password|rconpassword)$/i;
const NOT_OURS = [
	/^r_(mode|custom|fullscreen|allowresize|window|centerwindow|noborder|display|colorbits|depthbits|stencil|stereo|swapinterval|fbo|ext_|ati_|nv_|gl|allowextensions|smp|primitives|ignore|renderer)/,
	/^s_(?!(volume|musicvolume)$)/,
	/^(net_|rcon|password$|rate$|snaps$|cl_(maxpackets|packetdup|timenudge|nodelta|allowdownload|wwwdownload|punkbuster|renderer|profile|defaultprofile|guid|master|motd))/,
	/^(com|sv|g|fs|in|sys|vm)_/,
	/^(name|ttycon|cg_autoaction)$/, // the name stands on the page
];
// the engine's own files, which must not be replaced
const TAKEN = /^(default|default_left|etconfig|etconfig_server|etjs_defaults|preset_.*)\.cfg$/;

const between = (low, high) => ({ text: `${low} to ${high}`, allows: (value) => value >= low && value <= high });
const only = (number) => ({ text: String(number), allows: (value) => value === number });
/** What the competition rules set by themselves during a match (engine/etlegacy/etmain/configs/legacy*.config). */
export const RULES = {
	cl_freelook: only(1),
	cl_pitchspeed: only(0),
	cl_yawspeed: only(0),
	cg_simpleitems: between(0, 1),
	cg_visualeffects: only(0),
	cg_fov: between(75, 130),
	cg_shadows: between(0, 1),
	m_pitch: { text: '0.015 or more, or -0.015 or less', allows: (value) => Math.abs(value) >= 0.015 },
	m_yaw: between(-0.022, 0.022),
	r_ambientscale: only(0.5),
	r_drawentities: only(1),
	r_drawworld: only(1),
	r_lightmap: only(0),
	r_showtris: only(0),
	r_znear: only(3),
	r_clamptoedge: only(1),
	r_colormiplevels: only(0),
	r_detailtextures: only(0),
	r_flares: between(0, 1),
	r_subdivisions: between(1, 20),
	r_lodcurveerror: { text: '60 or more', allows: (value) => value >= 60 },
	r_wolffog: only(0),
	r_zfar: only(0),
};

/** The commands of a script, split where the engine splits them: at line ends and at ; outside of quotes. */
function* statements(text) {
	let rest = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '\n' || c === '\r' || (c === ';' && !quoted)) {
			yield rest.trim();
			rest = '';
			quoted = false;
		} else if (!quoted && c === '/' && text[i + 1] === '/') {
			while (i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r') {
				i++;
			}
		} else if (!quoted && c === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			i = end < 0 ? text.length : end + 1;
			rest += ' ';
		} else {
			quoted = c === '"' ? !quoted : quoted;
			rest += c;
		}
	}
	yield rest.trim();
}

/** The first word of a command and what follows it. */
function firstWord(text) {
	const [, inQuotes, plain, rest] = /^(?:"([^"]*)"?|([^\s"]+))\s*(.*)$/s.exec(text) ?? [];
	return [inQuotes ?? plain ?? '', rest ?? ''];
}

const fileName = (path) => {
	const name = path.split(/[/\\]/).pop().toLowerCase().replace(/[^\w.+-]/g, '_');
	return name.endsWith('.cfg') ? name : `${name}.cfg`;
};
const placeOf = (name) => (TAKEN.test(name) ? `my_${name}` : name);

/**
 * What the engine gets for the files a player chose.
 * @param {{ name: string, text: string }[]} chosen
 * @returns {{ files: { name: string, text: string }[], commands: number, leftOut: string[], missing: string[],
 *   outside: { name: string, value: string, allowed: string }[] }} the files to write; how many commands they have;
 *   settings and commands that were left out; files that are used but weren't chosen; settings the rules change
 */
export function readConfigs(chosen) {
	const sources = new Map(chosen.map(({ name, text }) => [fileName(name), text]));
	const leftOut = new Set();
	const missing = new Set();
	const used = new Set();
	const outside = new Map();
	let commands = 0;

	// "exec configs/Medic.cfg" -> "exec medic.cfg": the files lie next to each other here
	const pointToFiles = (text) => text.replace(/(\bexecq?\s+)(?:"([^"\n;]+)"|([^\s;"]+))/gi, (all, exec, quoted, plain) => {
		const name = fileName(quoted ?? plain);
		if (!sources.has(name)) {
			missing.add(name);
			return all;
		}
		used.add(name);
		return `${exec}${placeOf(name)}`;
	});

	const clean = (source) => {
		const lines = [];
		for (const statement of statements(pointToFiles(source))) {
			const [word, rest] = firstWord(statement);
			const command = word.toLowerCase();
			if (!command) {
				continue;
			}
			let line = statement;
			let setting = null;
			if (SETTERS.has(command)) {
				setting = firstWord(rest);
			} else if (SETTING.test(command)) {
				setting = [word, rest];
				line = `seta ${statement}`;
			} else if (/^execq?$/.test(command)) {
				if (!sources.has(fileName(firstWord(rest)[0]).replace(/^my_/, ''))) {
					continue; // named in `missing`
				}
			} else if (!COMMANDS.has(command)) {
				leftOut.add(command);
				continue;
			}
			if (setting) {
				const [name, value] = setting;
				const key = name.toLowerCase();
				if (!value || NOT_OURS.some((pattern) => pattern.test(key))) {
					leftOut.add(key);
					continue;
				}
				const plain = firstWord(value)[0];
				outside.delete(key);
				if (Object.hasOwn(RULES, key) && !RULES[key].allows(Number(plain))) {
					outside.set(key, { name, value: plain, allowed: RULES[key].text });
				}
			}
			lines.push(line);
			commands++;
		}
		return `${lines.join('\n')}\n`;
	};

	const files = new Map([...sources].map(([name, text]) => [placeOf(name), clean(text)]));
	// the engine runs autoexec.cfg by itself, and autoexec_medic.cfg and the like when they are needed
	let first = [...sources.keys()].filter((name) => name === 'etconfig.cfg');
	if (!sources.has('autoexec.cfg')) {
		const rest = [...sources.keys()].filter((name) => !used.has(name) && !/^autoexec_/.test(name));
		first = [...new Set([...first, ...rest])];
	}
	if (first.length) {
		files.set('autoexec.cfg', `${first.map((name) => `exec ${placeOf(name)}\n`).join('')}${files.get('autoexec.cfg') ?? ''}`);
	}
	return {
		files: [...files].map(([name, text]) => ({ name, text })),
		commands,
		leftOut: [...leftOut],
		missing: [...missing],
		outside: [...outside.values()],
	};
}

/** Text of a .cfg file. The old ones are from before UTF-8. */
export function decode(bytes) {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder('windows-1252').decode(bytes);
	}
}

/** The files this browser keeps, as they were chosen. */
export function keptConfigs() {
	try {
		const kept = JSON.parse(localStorage.getItem(KEY)) ?? [];
		return Array.isArray(kept) ? kept.filter((file) => typeof file?.name === 'string' && typeof file.text === 'string') : [];
	} catch {
		return [];
	}
}

/** Keep these files instead of the ones before; none: forget them. Throws a message for the player. */
export function keepConfigs(files) {
	if (!files.length) {
		localStorage.removeItem(KEY);
		return;
	}
	if (files.reduce((sum, { text }) => sum + text.length, 0) > MAX_SIZE) {
		throw new Error('That is too much: together the files can have 100 KB.');
	}
	if (files.some(({ text }) => text.includes('\0'))) {
		throw new Error('That doesn’t look like a config. Choose text files that end in .cfg.');
	}
	try {
		localStorage.setItem(KEY, JSON.stringify(files));
	} catch {
		throw new Error('This browser can’t keep the files. Private windows do that.');
	}
}

/** All files in a folder and the folders in it. */
function* walk(FS, folder) {
	for (const name of FS.readdir(folder)) {
		const path = `${folder}/${name}`;
		if (name !== '.' && name !== '..') {
			if (FS.isDir(FS.stat(path).mode)) {
				yield* walk(FS, path);
			} else {
				yield path;
			}
		}
	}
}

/**
 * Write the files where the engine looks for them, before it starts. Files of
 * the last time go. A file the player made in the game's console
 * (/writeconfig) steps aside and comes back when ours is gone.
 *
 * The game saves what a config sets as the player's own settings. So the
 * settings from before the first config are kept, and come back when the
 * player removes it: a config with "unbindall" can't spoil the game for good.
 */
export function installConfigs(FS, chosen) {
	const ours = chosen.length ? readConfigs(chosen).files : [];
	FS.mkdirTree(FOLDER);
	const text = (path) => FS.readFile(path, { encoding: 'utf8' });
	const exists = (path) => FS.analyzePath(path).exists;
	for (const path of [...walk(FS, FOLDER)].filter((one) => one.endsWith('.cfg') && text(one).startsWith(MARK))) {
		FS.unlink(path);
		if (exists(`${path}.aside`)) {
			FS.rename(`${path}.aside`, path);
		}
	}

	const before = `${FOLDER}/settings-before-config`;
	const settings = [...walk(FS, FOLDER)].filter((path) => path.endsWith('/etconfig.cfg'));
	if (ours.length && !exists(before)) {
		FS.writeFile(before, JSON.stringify(settings.map((path) => [path, text(path)])));
	} else if (!ours.length && exists(before)) {
		settings.forEach((path) => FS.unlink(path));
		JSON.parse(text(before)).forEach(([path, old]) => FS.writeFile(path, old));
		FS.unlink(before);
	}

	for (const { name, text: content } of ours) {
		const path = `${FOLDER}/${name}`;
		if (exists(path)) {
			FS.rename(path, `${path}.aside`);
		}
		FS.writeFile(path, MARK + content);
	}
}

/**
 * The settings the game saved in this browser: its newest etconfig.cfg, or
 * null. Reads the engine's storage (Emscripten's IDBFS) without the engine.
 */
export function savedConfig() {
	return new Promise((resolve) => {
		const opening = indexedDB.open('/home');
		// not there yet: don't leave an empty one behind for the engine to trip over
		opening.onupgradeneeded = () => opening.transaction.abort();
		opening.onerror = (event) => {
			event.preventDefault();
			resolve(null);
		};
		opening.onsuccess = () => {
			const database = opening.result;
			const files = [];
			const done = () => {
				database.close();
				files.sort((a, b) => b.timestamp - a.timestamp);
				resolve(files.length ? decode(files[0].contents) : null);
			};
			if (!database.objectStoreNames.contains('FILE_DATA')) {
				done();
				return;
			}
			const cursor = database.transaction('FILE_DATA').objectStore('FILE_DATA').openCursor();
			cursor.onerror = done;
			cursor.onsuccess = () => {
				const at = cursor.result;
				if (!at) {
					done();
					return;
				}
				if (/\/etconfig\.cfg$/.test(String(at.key)) && at.value?.contents) {
					files.push(at.value);
				}
				at.continue();
			};
		};
	});
}
