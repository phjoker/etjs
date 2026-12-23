// etjs browser loader: loads the game files (game-files.js), prepares the
// virtual filesystem, routes UDP traffic through the gateway and starts the
// ET: Legacy engine.

import createETL from './engine/etl.js';
import { isValidPassword, isValidServerAddress, sanitizeName } from './args.js';
import { findGameFiles, loadGameFiles } from './game-files.js';
import { preferFastCard, renderSize } from './graphics.js';
import { createPacer } from './pace.js';
import { installConfigs } from './player-config.js';
import { gatewayUrl, serverUrl } from './site.js';
import { createSound } from './sound.js';
import { isTouch, stageSize } from './stage.js';

export { isValidPassword, isValidServerAddress, sanitizeName };

const ENGINE_FILES = [
	// Client mod compiled to WebAssembly side modules + matching mod assets.
	// Revalidated with the server on every start (cheap 304s via the HTTP cache).
	{ path: 'legacy/cgame.mp.wasm32.so', url: new URL('engine/legacy/cgame.mp.wasm32.so', import.meta.url).href },
	{ path: 'legacy/ui.mp.wasm32.so', url: new URL('engine/legacy/ui.mp.wasm32.so', import.meta.url).href },
	{ path: 'legacy/etjs_legacy_assets.pk3', url: new URL('engine/legacy/etjs_legacy_assets.pk3', import.meta.url).href },
];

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
	if (!response.ok) {
		throw new Error(`HTTP ${response.status} for ${file.path}`);
	}
	return new Uint8Array(await response.arrayBuffer());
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
 * Load the files before the player presses the button, so the game starts
 * sooner. Only worth it for files that are in this browser already.
 */
let prepared = null;
export function prepareFiles(gameFiles) {
	const listeners = new Set();
	let loaded = 0;
	prepared = {
		gameFiles,
		onBytes(listener) {
			listeners.add(listener);
			listener(loaded);
		},
		data: loadGameFiles(gameFiles, (n) => {
			loaded += n;
			listeners.forEach((listener) => listener(loaded));
		}),
		engineFiles: Promise.all(ENGINE_FILES.map(async (file) => [file.path, await fetchEngineFile(file)])),
	};
	prepared.data.catch(() => {}); // whoever uses them reports it
	prepared.engineFiles.catch(() => {});
	return prepared;
}

/**
 * Route every UDP destination through the gateway: SOCKFS opens one WebSocket
 * per peer, and we point it at  <gateway>/udp/<host>/<port>.
 */
function routeSocketsThroughGateway(Module, gateway) {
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
		Module.websocket.url = `${gateway}/udp/${encodeURIComponent(addr)}/${Number(port)}`;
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
 * @param {object} [options.gameFiles] result of findGameFiles()
 * @param {boolean} [options.licenseAccepted] the player accepted the game files' license (if needsLicense)
 * @param {string[]} [options.extraArgs] trusted engine arguments (never user input)
 * @param {(Module: object) => Promise<void>} [options.transport] carries the packets instead of the gateway (rooms/)
 * @param {(packs: [string, Uint8Array][], engineFiles: [string, Uint8Array][]) => void} [options.onFiles] all files are
 *   here; copy what you need before returning, the engine takes them over
 * @param {{ name: string, text: string }[]} [options.configs] the player's own .cfg files (player-config.js); [] takes
 *   back those of the last time
 * @param {string} [options.picture] 'auto', 'sharp' or 'fast' (graphics.js)
 * @param {boolean} [options.muted] start with sound off (see Module.etjsSetMuted)
 * @param {(text: string) => void} [options.onStatus]
 * @param {(fraction: number) => void} [options.onProgress]
 * @param {(line: string) => void} [options.onLog]
 * @param {(address: string|null) => void} [options.onServer] joined a server, or left it
 * @param {(reason: string) => void} [options.onLeave] the player is out of the match: left, kicked or an error. Without
 *   it the game shows its own main menu
 * @param {(reason: string) => void} [options.onCrash] the engine broke down: without this the player looks at a frozen picture
 * @param {(address: string, pak: string) => void} [options.onIncompatible] the server needs game code we don't have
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

	const gameFiles = options.gameFiles ?? await findGameFiles();
	if (gameFiles.needsLicense && !options.licenseAccepted) {
		throw new Error('The game files need their license to be accepted first.');
	}

	// Compile and start the engine runtime while the game data downloads.
	const sound = await createSound(Boolean(options.muted));
	preferFastCard(canvas);
	const modulePromise = createETL({
		canvas,
		SDL2: sound.sdl,
		websocket: { url: 'ws://', subprotocol: 'binary' },
		print: log,
		printErr: log,
		// There is no terminal: stdin is always at end-of-file. Without this,
		// Emscripten asks for console input with window.prompt() (Safari shows it).
		stdin: () => null,
		locateFile: (file) => new URL(`engine/${file}`, import.meta.url).href,
		// fast-download redirects (sv_wwwBaseURL) are fetched through this proxy
		etjsDownloadProxy: serverUrl('dl'),
	});
	modulePromise.catch(() => {}); // reported below, after the downloads

	const megabytes = (bytes) => Math.round(bytes / 1e6);
	const files = prepared?.gameFiles === gameFiles ? prepared : prepareFiles(gameFiles);
	prepared = null;
	files.onBytes((loaded) => {
		progress(loaded / gameFiles.total);
		status(`${gameFiles.cached ? 'Loading' : 'Downloading'} game files: ${megabytes(loaded)} of ${megabytes(gameFiles.total)} MB`);
	});
	const data = await files.data;

	status('Loading client…');
	// rooms run our own version
	const olderFiles = options.transport ? [] : await versionedEngineFiles();
	const engineFiles = [
		...await files.engineFiles,
		...await Promise.all(olderFiles.map(async (file) => [file.path, await fetchEngineFile(file)])),
	];

	options.onFiles?.(data, engineFiles);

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
	if (options.configs) {
		installConfigs(FS, options.configs);
	}
	// saving takes time away from the game: wait for a moment without play
	setInterval(() => {
		if (!document.pointerLockElement && !(isTouch && Module._Sys_EmscriptenScreen() === 0)) {
			syncer.save();
		}
	}, 30_000);
	document.addEventListener('pointerlockchange', () => {
		if (!document.pointerLockElement) {
			syncer.save();
		}
	});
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
	addEventListener('pageshow', (event) => {
		if (event.persisted) {
			location.reload(); // "Back" to a page that already left the match
		}
	});
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') {
			syncer.save();
		}
	});

	if (options.transport) {
		status('Connecting…');
		await options.transport(Module);
	} else {
		routeSocketsThroughGateway(Module, gatewayUrl());
	}
	if (isTouch) {
		Module.etjsMouse = { x: 0, y: 0 }; // touch.js
		Module._Sys_EmscriptenTouch(1);
	} else {
		manageMouseCapture(canvas, Module);
		followMouse(canvas, Module);
	}

	const [width, height] = renderSize(options.picture);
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
		'+set', 's_sdlDevSamps', String(sound.samples),
		// mix no more than the sound output can use before the next frame
		'+set', 's_mixahead', sound.samples < 2048 ? '0.06' : '0.2',
		// no recording of demos: it would write to the browser's storage all match
		'+set', 'cg_autoAction', '0',
		'+set', 'r_ext_multisample', '0',
		'+set', 'r_fbo', '0',
		// in a room everybody has the same files: take none from a host
		'+set', 'cl_allowDownload', options.transport ? '0' : '1',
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
	Module.etjsSetMuted = sound.setMuted;
	// the engine reports which server it joined ('' when it leaves)
	let currentServer = '';
	Module.etjsOnServer = (address) => {
		currentServer = address;
		options.onServer?.(address || null);
	};
	// ...and servers whose game code it can't run: named at once if the
	// server's pack list shows it, else ('') found while loading its packs
	Module.etjsOnIncompatible = (address, pak) => {
		const server = address || currentServer;
		if (server && !options.transport) {
			reportIncompatible(server, pak);
			options.onIncompatible?.(server, pak);
		}
	};
	if (options.onLeave) {
		let out = false;
		Module.etjsOnLeave = (reason) => {
			if (!out) {
				out = true;
				// not from inside an engine frame
				setTimeout(() => options.onLeave(reason.replace(/\^./g, '').trim()), 0);
			}
		};
		/** Stop drawing and sound while out of the match, or go back in. */
		Module.etjsPause = (on) => {
			Module._Sys_EmscriptenPause(on ? 1 : 0);
			Module.etjsPaused = on;
			sound.setPlaying(!on);
			if (!on) {
				out = false;
				startInputLoop(Module);
			}
		};
	}
	// a crash in a frame that the browser called
	addEventListener('error', ({ error }) => {
		if (error instanceof WebAssembly.RuntimeError && !Module.etjsPaused) {
			Module.etjsPaused = true;
			sound.setPlaying(false);
			options.onCrash?.(error.message);
		}
	});
	Module.callMain(args);
	startInputLoop(Module);
	followWindowSize(Module, options.picture);
	if (options.picture !== 'sharp') {
		const pacer = createPacer({ setScale: Module._wgl_SetScale, busy: Module._Sys_EmscriptenBusy });
		Module.etjsScale = pacer.scale;
		const frame = (time) => {
			if (!Module.etjsPaused) {
				pacer.frame(time);
			}
			requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	}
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
 *   show its menu when the browser let it go (Esc, switching tabs). The game
 *   says what it wants via Module.etjsOnMouseGrab.
 * - The page's menu and buttons lie over the canvas. A mouse on them has left
 *   the canvas, not the game: the game must not hear of it. It would let go of
 *   the mouse, the menu would go, the mouse would be back on the canvas, the
 *   game would want it again, and so on, many times a second.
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
	document.addEventListener('pointerlockchange', () => {
		report();
		if (document.pointerLockElement === canvas) {
			// after a new window size the game waits for the mouse to come in
			canvas.dispatchEvent(new MouseEvent('mouseenter'));
		}
	});
	addEventListener('mouseleave', (event) => {
		if (event.target === canvas) {
			event.stopImmediatePropagation();
		}
	}, true);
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

/**
 * Collect the mouse's movement for the engine (IN_PageMouse).
 *
 * Browsers hold mousemove back until the next picture. pointerrawupdate comes
 * at once, so the commands between two pictures have the mouse as it is at that
 * moment. mousemove then only adds what the raw events didn't have: all of it
 * in browsers without them.
 *
 * One pixel of movement is one count, as in the desktop game: aiming feels the
 * same in every window size, on every screen and with every picture setting.
 */
function followMouse(canvas, Module) {
	const mouse = { x: 0, y: 0 };
	Module.etjsMouse = mouse;
	let rawX = 0;
	let rawY = 0;
	canvas.addEventListener('pointerrawupdate', (event) => {
		if (event.pointerType === 'mouse') {
			rawX += event.movementX;
			rawY += event.movementY;
			mouse.x += event.movementX;
			mouse.y += event.movementY;
		}
	});
	canvas.addEventListener('mousemove', (event) => {
		mouse.x += event.movementX - rawX;
		mouse.y += event.movementY - rawY;
		rawX = 0;
		rawY = 0;
	});
}

/**
 * When the window size settles, ask the engine to render at the new size
 * (a video restart, like resizing the desktop game's window). Until then the
 * page keeps the old picture in proportion.
 */
function followWindowSize(Module, picture) {
	let timer = 0;
	let shape = stageSize()[0] / stageSize()[1];
	const apply = () => {
		const [width, height] = renderSize(picture);
		const now = stageSize()[0] / stageSize()[1];
		if (isTouch && Math.abs(now / shape - 1) < 0.12) {
			return; // only the browser's bars came or went: not worth a pause
		}
		shape = now;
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
	fetch(serverUrl('api/servers/incompatible'), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ addr: address, pak: pak.replace(/[^\w./-]/g, '_').slice(0, 80) }),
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
		if (Module.etjsPaused) {
			return;
		}
		let wait;
		try {
			wait = Module._Sys_EmscriptenTick();
		} catch (error) {
			if (error !== 'unwind' && error?.name !== 'ExitStatus') {
				reportError(error); // to the listener for crashes
			}
			return; // the engine stopped
		}
		setTimeout(tick, Math.max(0, wait - 0.5));
	};
	setTimeout(tick, 0);
}
