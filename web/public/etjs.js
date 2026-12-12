// etjs browser loader: downloads game data, prepares the virtual filesystem,
// routes UDP traffic through the gateway and starts the ET: Legacy engine.

import createETL from './engine/etl.js';
import { isValidPassword, isValidServerAddress, sanitizeName } from './args.js';

export { isValidPassword, isValidServerAddress, sanitizeName };

const DATA_CACHE = 'etjs-data-v2';
const OLD_CACHES = ['etjs-data-v1'];
const MAX_RENDER_WIDTH = 3840;
const MAX_RENDER_HEIGHT = 2160;
const ENGINE_FILES = [
	// Client mod compiled to WebAssembly side modules + matching mod assets.
	// Revalidated with the server on every start (cheap 304s via the HTTP cache).
	{ path: 'legacy/cgame.mp.wasm32.so', url: new URL('engine/legacy/cgame.mp.wasm32.so', import.meta.url).href },
	{ path: 'legacy/ui.mp.wasm32.so', url: new URL('engine/legacy/ui.mp.wasm32.so', import.meta.url).href },
	{ path: 'legacy/etjs_legacy_assets.pk3', url: new URL('engine/legacy/etjs_legacy_assets.pk3', import.meta.url).href },
];
/**
 * Read a response body into one buffer. With a known size the buffer is
 * allocated once and filled in place (no second copy).
 */
async function readBody(response, expectedSize, onBytes) {
	const reader = response.body.getReader();
	if (expectedSize > 0) {
		const out = new Uint8Array(expectedSize);
		let offset = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (offset + value.byteLength > expectedSize) {
				await reader.cancel();
				throw new Error('file is larger than expected');
			}
			out.set(value, offset);
			offset += value.byteLength;
			onBytes(value.byteLength);
		}
		if (offset !== expectedSize) {
			throw new Error(`incomplete download (${offset} of ${expectedSize} bytes)`);
		}
		return out;
	}
	const chunks = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		chunks.push(value);
		size += value.byteLength;
		onBytes(value.byteLength);
	}
	const out = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

async function openDataCache() {
	if (!('caches' in globalThis)) {
		return null;
	}
	try {
		for (const name of OLD_CACHES) {
			await caches.delete(name);
		}
		return await caches.open(DATA_CACHE);
	} catch {
		return null; // e.g. storage disabled in private browsing
	}
}

/** Fetch a game data file, from Cache Storage when we already have this version. */
async function fetchData(cache, file, onBytes) {
	const key = `${file.url}?v=${encodeURIComponent(file.version ?? file.size)}`;
	const cached = cache ? await cache.match(key).catch(() => undefined) : undefined;
	if (cached) {
		try {
			return await readBody(cached, file.size, onBytes);
		} catch {
			await cache.delete(key).catch(() => {}); // damaged entry: download again
		}
	}
	const response = await fetch(file.url, { cache: 'no-store' });
	if (!response.ok || !response.body) {
		throw new Error(`HTTP ${response.status} for ${file.path}`);
	}
	// store while reading: the two streams are consumed together, so the body isn't buffered twice
	const stored = cache ? cache.put(key, response.clone()).catch((error) => console.warn(`not cached: ${file.path}`, error)) : null;
	const bytes = await readBody(response, file.size, onBytes);
	await stored;
	return bytes;
}

/** Drop cached data files that are no longer in the manifest. */
async function pruneDataCache(cache, files) {
	if (!cache) {
		return;
	}
	const keep = new Set(files.map((f) => new URL(`${f.url}?v=${encodeURIComponent(f.version ?? f.size)}`, location.href).href));
	for (const request of await cache.keys()) {
		if (!keep.has(request.url)) {
			await cache.delete(request);
		}
	}
}

/**
 * Game code for older ET: Legacy versions (legacy/<pak>/cgame.mp.wasm32.so),
 * listed in engine/legacy/versions.json by the build. The engine picks the
 * one matching the server's legacy pak.
 */
async function versionedEngineFiles() {
	const response = await fetch(new URL('engine/legacy/versions.json', import.meta.url), { cache: 'no-cache' }).catch(() => null);
	if (!response?.ok) {
		return [];
	}
	const { versions = [] } = await response.json().catch(() => ({}));
	return versions
		.filter((name) => typeof name === 'string' && /^legacy_v\d[\w.-]{0,40}$/.test(name) && !name.includes('..'))
		.map((name) => ({
			path: `legacy/${name}/cgame.mp.wasm32.so`,
			url: new URL(`engine/legacy/${name}/cgame.mp.wasm32.so`, import.meta.url).href,
		}));
}

async function fetchEngineFile(file) {
	const response = await fetch(file.url, { cache: 'no-cache' });
	if (!response.ok || !response.body) {
		throw new Error(`HTTP ${response.status} for ${file.path}`);
	}
	// Content-Length may be the compressed size, so don't trust it as the file size
	return readBody(response, 0, () => {});
}

function mkdirs(FS, dir) {
	let current = '';
	for (const part of dir.split('/').filter(Boolean)) {
		current += `/${part}`;
		if (!FS.analyzePath(current).exists) {
			FS.mkdir(current);
		}
	}
}

function writeFile(FS, path, bytes) {
	mkdirs(FS, path.slice(0, path.lastIndexOf('/')));
	// canOwn: the filesystem keeps this buffer instead of copying it
	FS.writeFile(path, bytes, { canOwn: true });
}

/** Mod libraries are only loaded from the client build; drop any stray copies. */
function removeStaleLibraries(FS, dir) {
	for (const name of FS.readdir(dir)) {
		if (name === '.' || name === '..') {
			continue;
		}
		const full = `${dir}/${name}`;
		if (FS.isDir(FS.stat(full).mode)) {
			removeStaleLibraries(FS, full);
		} else if (/\.(so|dll|dylib)$|_mac$/i.test(name)) {
			FS.unlink(full);
		}
	}
}

/** Persists /home (profile, config, downloaded maps) to IndexedDB, one sync at a time. */
function createSyncer(FS) {
	let running = null;
	let again = false;
	const sync = (populate) => new Promise((resolve) => FS.syncfs(populate, (error) => {
		if (error) {
			console.warn('IDBFS sync failed', error);
		}
		resolve();
	}));
	const save = () => {
		if (running) {
			again = true;
			return running;
		}
		running = sync(false).finally(() => {
			running = null;
			if (again) {
				again = false;
				save();
			}
		});
		return running;
	};
	return { load: () => sync(true), save };
}

/**
 * Give the engine an audio context whose output runs through our own gain
 * node, so the page can mute or change the volume at any time. (SDL resumes a
 * suspended context on every click, so suspending it is not enough.)
 */
function createAudio(muted) {
	const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
	if (!Context) {
		return { sdl: {}, setMuted: () => {} };
	}
	const context = new Context({ latencyHint: 'interactive' });
	const gain = context.createGain();
	gain.gain.value = muted ? 0 : 1;
	gain.connect(context.destination);
	const proxy = new Proxy(context, {
		get(target, key) {
			if (key === 'destination') {
				return gain;
			}
			const value = Reflect.get(target, key, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
		set(target, key, value) {
			return Reflect.set(target, key, value, target);
		},
	});
	return {
		sdl: { audioContext: proxy },
		setMuted(on) {
			gain.gain.setTargetAtTime(on ? 0 : 1, context.currentTime, 0.015);
		},
	};
}

/**
 * Route every UDP destination through the gateway: SOCKFS opens one WebSocket
 * per peer, and we point it at  <gateway>/udp/<host>/<port>.
 */
function routeSocketsThroughGateway(Module, gatewayUrl) {
	const sockOps = Module.SOCKFS?.websocket_sock_ops;
	if (!sockOps) {
		throw new Error('SOCKFS is not exported by the engine build');
	}
	const createPeer = sockOps.createPeer;
	sockOps.createPeer = function (sock, addr, port) {
		if (typeof addr !== 'string') {
			return createPeer.call(this, sock, addr, port);
		}
		const previous = Module.websocket.url;
		Module.websocket.url = `${gatewayUrl}/udp/${encodeURIComponent(addr)}/${Number(port)}`;
		try {
			return createPeer.call(this, sock, addr, port);
		} finally {
			Module.websocket.url = previous;
		}
	};
}

/**
 * Start the game.
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {string} [options.name] player name
 * @param {string} [options.connect] server address to join, e.g. "1.2.3.4:27960"
 * @param {string[]} [options.extraArgs] trusted engine arguments (never user input)
 * @param {boolean} [options.muted] start with sound off (see Module.etjsSetMuted)
 * @param {(text: string) => void} [options.onStatus]
 * @param {(fraction: number) => void} [options.onProgress]
 * @param {(line: string) => void} [options.onLog]
 */
export async function startETJS(options) {
	const { canvas } = options;
	const status = options.onStatus ?? (() => {});
	const progress = options.onProgress ?? (() => {});
	const log = options.onLog ?? ((line) => console.log(line));

	const name = sanitizeName(options.name);
	const connect = options.connect ? String(options.connect).trim() : '';
	if (connect && !isValidServerAddress(connect)) {
		throw new Error('That server address doesn’t look right. Use host or host:port.');
	}

	status('Loading game data list…');
	const manifestResponse = await fetch('/data/manifest.json', { cache: 'no-cache' });
	if (!manifestResponse.ok) {
		throw new Error(`Game data list unavailable (HTTP ${manifestResponse.status})`);
	}
	const manifest = await manifestResponse.json();
	const files = Array.isArray(manifest.files) ? manifest.files : [];
	if (!files.some((f) => f.path === 'etmain/pak0.pk3')) {
		throw new Error('Game data (etmain/pak0.pk3) is not available on this server.');
	}

	// Compile and start the engine runtime while the game data downloads.
	const gatewayUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
	const audio = createAudio(Boolean(options.muted));
	const modulePromise = createETL({
		canvas,
		SDL2: audio.sdl,
		websocket: { url: 'ws://', subprotocol: 'binary' },
		print: log,
		printErr: log,
		// There is no terminal: stdin is always at end-of-file. Without this,
		// Emscripten asks for console input with window.prompt() (Safari shows it).
		stdin: () => null,
		locateFile: (file) => new URL(`engine/${file}`, import.meta.url).href,
		// fast-download redirects (sv_wwwBaseURL) are fetched through this proxy
		etjsDownloadProxy: new URL('/dl', location.href).href,
	});
	modulePromise.catch(() => {}); // reported below, after the downloads

	const cache = await openDataCache();
	const total = files.reduce((sum, f) => sum + f.size, 0);
	let loaded = 0;
	const data = [];
	for (const file of files) {
		if (!/^[a-z0-9_]+\/[A-Za-z0-9_.-]+\.pk3$/.test(file.path)) {
			throw new Error(`Unexpected game data file "${file.path}"`);
		}
		status(`Loading ${file.path}…`);
		data.push([file.path, await fetchData(cache, file, (n) => {
			loaded += n;
			progress(total ? loaded / total : 1);
		})]);
	}
	pruneDataCache(cache, files).catch(() => {});

	status('Loading client…');
	const allEngineFiles = [...ENGINE_FILES, ...await versionedEngineFiles()];
	const engineFiles = await Promise.all(allEngineFiles.map(async (file) => [file.path, await fetchEngineFile(file)]));

	status('Starting engine…');
	const Module = await modulePromise;
	const { FS } = Module;
	for (const [path, bytes] of [...data, ...engineFiles]) {
		writeFile(FS, `/etl/${path}`, bytes);
	}
	data.length = 0; // owned by the filesystem now

	mkdirs(FS, '/home');
	FS.mount(Module.IDBFS, {}, '/home');
	const syncer = createSyncer(FS);
	await syncer.load();
	removeStaleLibraries(FS, '/home');
	setInterval(syncer.save, 10_000);
	addEventListener('pagehide', () => {
		// leave the server cleanly: the disconnect goes out over the open
		// WebSocket before the page (and with it the gateway relay) closes
		try {
			Module._Sys_EmscriptenPageHide?.();
		} catch (error) {
			console.warn('disconnect on close failed', error);
		}
		syncer.save();
	});
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') {
			syncer.save();
		}
	});

	routeSocketsThroughGateway(Module, gatewayUrl);
	manageMouseCapture(canvas, Module);

	const [width, height] = renderSize();
	const args = [
		'+set', 'ttycon', '0',
		'+set', 'fs_basepath', '/etl',
		'+set', 'fs_homepath', '/home',
		'+set', 'r_mode', '-1',
		'+set', 'r_customwidth', String(width),
		'+set', 'r_customheight', String(height),
		'+set', 'r_fullscreen', '0',
		// the page decides the size (followWindowSize), not SDL
		'+set', 'r_allowResize', '0',
		// Browser audio runs its callback on the page's main thread. 2048
		// samples (~43 ms) rides out short hiccups that crackle at 1024.
		'+set', 's_sdlDevSamps', '2048',
		'+set', 'r_ext_multisample', '0',
		'+set', 'r_fbo', '0',
		'+set', 'cl_allowDownload', '1',
	];
	if (name) {
		args.push('+set', 'name', name);
	}
	args.push(...(options.extraArgs ?? []));
	// a server password from an invite link (letters, digits, _ and - only:
	// it goes on the engine command line)
	if (options.password && isValidPassword(options.password)) {
		args.push('+set', 'password', options.password);
	}
	if (connect) {
		args.push('+connect', connect);
	}

	status('');
	Module.etjsSetMuted = audio.setMuted;
	// the engine reports which server it joined ('' when it leaves)
	Module.etjsOnServer = (address) => options.onServer?.(address || null);
	// ...and servers it found running modified game code
	Module.etjsOnIncompatible = (address, pak) => {
		reportIncompatible(address, pak);
		options.onIncompatible?.(address, pak);
	};
	Module.callMain(args);
	startInputLoop(Module);
	followWindowSize(Module);
	return Module;
}

/**
 * Mouse capture (pointer lock).
 *
 * - Ask for raw movement: no OS pointer acceleration, like desktop ET's raw
 *   input. Supported by Chromium browsers; elsewhere (or if the system
 *   refuses) the normal capture is used.
 * - Report on the canvas (`etjs:capture` event, detail `{ wanted, locked }`)
 *   whether the game wants the mouse and whether it has it, so the page can
 *   cover the game with "click to resume" when the browser let it go (Esc,
 *   switching tabs). The game says what it wants via Module.etjsOnMouseGrab.
 */
function manageMouseCapture(canvas, Module) {
	let wanted = false;
	const report = (error = null) => {
		const locked = document.pointerLockElement === canvas;
		canvas.dispatchEvent(new CustomEvent('etjs:capture', { detail: { wanted, locked, error } }));
	};
	Module.etjsOnMouseGrab = (on) => {
		wanted = Boolean(on);
		report();
	};
	document.addEventListener('pointerlockchange', report);
	// Safari and Firefox report refusals only through this event
	document.addEventListener('pointerlockerror', () => report({ name: 'PointerLockError', message: '' }));

	const request = HTMLCanvasElement.prototype.requestPointerLock;
	if (!request) {
		return;
	}
	canvas.requestPointerLock = function (options) {
		let result;
		try {
			result = request.call(this, { ...options, unadjustedMovement: true });
		} catch {
			return request.call(this, options);
		}
		if (result && typeof result.catch === 'function') {
			// The engine ignores the result, so handle refusals here (e.g. no
			// click yet): try plain capture once, then just note it.
			return result.catch((error) => {
				if (error?.name === 'NotSupportedError') {
					return Promise.resolve(request.call(this, options)).catch(() => {});
				}
				console.debug('mouse capture refused:', error?.message ?? error);
				report({ name: error?.name ?? 'Error', message: String(error?.message ?? '') });
			});
		}
		return result;
	};
}

/** Render at device resolution, capped so 4K+ screens don't crush the frame rate. */
function renderSize() {
	const dpr = Math.min(devicePixelRatio || 1, 2);
	return [
		Math.min(MAX_RENDER_WIDTH, Math.max(640, Math.floor(innerWidth * dpr))),
		Math.min(MAX_RENDER_HEIGHT, Math.max(480, Math.floor(innerHeight * dpr))),
	];
}

/**
 * When the window size settles, ask the engine to render at the new size
 * (a video restart, like resizing the desktop game's window). Until then the
 * page keeps the old picture in proportion.
 */
function followWindowSize(Module) {
	let timer = 0;
	const apply = () => {
		const [width, height] = renderSize();
		try {
			Module._Sys_EmscriptenResize(width, height);
		} catch (error) {
			console.warn('resize failed', error);
		}
	};
	addEventListener('resize', () => {
		clearTimeout(timer);
		timer = setTimeout(apply, 400);
	});
}

/**
 * Tell the gateway's server list that a server runs modified game code, so
 * other players aren't sent there. The gateway only accepts this from players
 * who actually joined that server.
 */
function reportIncompatible(address, pak) {
	fetch('/api/servers/incompatible', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ addr: address, pak }),
		keepalive: true,
	}).catch(() => {});
}

/**
 * Run the engine's input/network frames between painted frames (see
 * Sys_EmscriptenTick), so commands go out at com_maxfps, not the display rate.
 * Hidden tabs throttle timers to about once a second, which still keeps the
 * connection alive.
 */
function startInputLoop(Module) {
	const tick = () => {
		let wait;
		try {
			wait = Module._Sys_EmscriptenTick();
		} catch (error) {
			if (error !== 'unwind' && error?.name !== 'ExitStatus') {
				console.error('engine frame failed', error);
			}
			return; // the engine stopped
		}
		setTimeout(tick, Math.max(0, wait - 0.5));
	};
	setTimeout(tick, 0);
}
