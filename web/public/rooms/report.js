// Match reports: how smoothly the game ran for each player, to find the cause
// of lag afterwards. Every player's game notes a few numbers every 5 seconds.
// They stay in that browser and go to the host of the room (nowhere else), who
// can save one file with everybody's numbers.
//
// What is in it: soldier names, the kind of computer (browser, graphics card,
// screen), timings, the game's own warnings, and the moments a player marked.
// What is not: internet addresses, chat, or the room's link.

const EVERY_MS = 5000;
const KEEP_MATCHES = 10;
const MAX_ENTRIES = 6000; // of one player in one match: over 8 hours
const MAX_TOTAL = 60_000; // of everybody together
const MAX_EVENTS = 300;

// ---------------------------------------------------------------- measuring

/** Counts a player's packets, and how evenly they come in. */
export function createMeter() {
	let last = 0;
	let gaps = [];
	const now = { received: 0, bytes: 0, sent: 0, dropped: 0 };
	return {
		received(size) {
			const time = performance.now();
			if (last) {
				gaps.push(time - last);
			}
			last = time;
			now.received++;
			now.bytes += size;
		},
		sent(ok) {
			now[ok ? 'sent' : 'dropped']++;
		},
		take() {
			gaps.sort((a, b) => a - b);
			const at = (part) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * part))] ?? 0);
			const result = { ...now, gap50: at(0.5), gap95: at(0.95), gapMax: at(1) };
			gaps = [];
			Object.assign(now, { received: 0, bytes: 0, sent: 0, dropped: 0 });
			return result;
		},
	};
}

/** What the browser says about a direct connection. No addresses: only what kind of route it is. */
export async function describeRoute(connection) {
	const stats = await connection?.getStats().catch(() => null);
	for (const pair of stats?.values() ?? []) {
		if (pair.type === 'candidate-pair' && pair.nominated && pair.state === 'succeeded') {
			const [mine, theirs] = [stats.get(pair.localCandidateId), stats.get(pair.remoteCandidateId)];
			return {
				rtt: Math.round((pair.currentRoundTripTime ?? 0) * 1000),
				route: `${mine?.candidateType ?? '?'}-${theirs?.candidateType ?? '?'} ${mine?.protocol ?? ''}`.trim(),
			};
		}
	}
	return {};
}

export function aboutThisComputer(graphics) {
	const brands = navigator.userAgentData?.brands?.map(({ brand, version }) => `${brand} ${version}`).join(', ');
	return {
		browser: (brands ? `${brands} on ${navigator.userAgentData.platform}` : navigator.userAgent).slice(0, 250),
		graphics: String(graphics).slice(0, 200),
		cores: navigator.hardwareConcurrency ?? 0,
		memory: navigator.deviceMemory ?? 0,
		screen: `${screen.width}x${screen.height} @${devicePixelRatio}`,
		network: navigator.connection?.type ?? navigator.connection?.effectiveType ?? '',
	};
}

/**
 * Take notes while the game runs.
 * @param {object} options
 * @param {object} options.Module the engine
 * @param {string} options.graphics name of the graphics card
 * @param {() => Promise<object>} options.network packets and route of the last seconds
 * @param {(entry: object) => void} options.onEntry
 */
export function takeNotes({ Module, graphics, network, onEntry }) {
	let events = 0;
	const add = (entry) => onEntry({ time: Date.now(), ...entry });
	const event = (what) => {
		if (events++ < MAX_EVENTS) {
			add({ event: String(what).slice(0, 300) });
		}
	};
	add({ about: aboutThisComputer(graphics) });

	let before = {};
	const note = async () => {
		const stats = JSON.parse(Module.UTF8ToString(Module._Sys_EmscriptenStats()));
		const since = (name) => Math.max(0, stats[name] - (before[name] ?? 0));
		const game = { ...stats };
		for (const name of ['inMatch', 'waiting', 'updates', 'lost', 'commands']) {
			game[name] = since(name);
		}
		before = stats;
		add({
			game,
			net: await network(),
			size: `${Module.canvas.width}x${Module.canvas.height}${Module.etjsScale?.() < 1 ? ` at ${Math.round(Module.etjsScale() * 100)}%` : ''}`,
			...document.visibilityState === 'hidden' && { hidden: true },
			...document.pointerLockElement && { mouse: true },
			...document.fullscreenElement && { full: true },
		});
	};
	const timer = setInterval(() => note().catch(() => {}), EVERY_MS);

	let observer = null;
	if (PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) {
		observer = new PerformanceObserver((list) => {
			for (const { duration, scripts = [] } of list.getEntries()) {
				if (document.visibilityState === 'visible' && duration > 60) {
					event(`slow picture: ${Math.round(duration)} ms (${scripts.map((script) => `${script.invoker} ${Math.round(script.duration)}`).join(', ').slice(0, 200)})`);
				}
			}
		});
		observer.observe({ type: 'long-animation-frame' });
	}
	const onVisibility = () => event(`tab ${document.visibilityState}`);
	document.addEventListener('visibilitychange', onVisibility);

	return {
		event,
		/** The engine's warnings, without anything players wrote. */
		log(line) {
			const text = line.replace(/\x1b\[[\d;]*m|\^./g, '');
			if (/^\s*\d*\s*(\[skipnotify\])?(WARNING|ERROR)\b/.test(text)) {
				event(text.trim());
			}
		},
		mark: () => add({ mark: true }),
		stop() {
			clearInterval(timer);
			observer?.disconnect();
			document.removeEventListener('visibilitychange', onVisibility);
		},
	};
}

/** An entry from another player: only plain, small values in the shape we know. */
export function cleanEntry(entry) {
	const plain = (value, depth) => {
		if (typeof value === 'number') {
			return Number.isFinite(value) ? value : 0;
		}
		if (typeof value === 'string') {
			return value.slice(0, 300);
		}
		if (typeof value === 'boolean') {
			return value;
		}
		if (value && typeof value === 'object' && !Array.isArray(value) && depth < 2) {
			return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, inner]) => [key.slice(0, 20), plain(inner, depth + 1)]));
		}
		return null;
	};
	return entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.time === 'number' ? plain(entry, 0) : null;
}

// ---------------------------------------------------------------- keeping

const done = (request) => new Promise((resolve, reject) => {
	request.onsuccess = () => resolve(request.result);
	request.onerror = () => reject(request.error);
});

let opening = null;
function open() {
	opening ??= new Promise((resolve, reject) => {
		const request = indexedDB.open('etjs-reports', 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore('matches', { keyPath: 'id' });
			request.result.createObjectStore('entries', { autoIncrement: true }).createIndex('match', 'match');
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return opening;
}

async function remove(id) {
	const transaction = (await open()).transaction(['matches', 'entries'], 'readwrite');
	transaction.objectStore('matches').delete(id);
	const entries = transaction.objectStore('entries');
	for (const key of await done(entries.index('match').getAllKeys(id))) {
		entries.delete(key);
	}
}

/** The matches this browser has notes of, newest first. */
export async function listReports() {
	const matches = await done((await open()).transaction('matches').objectStore('matches').getAll());
	return matches.sort((a, b) => b.id - a.id);
}

export async function deleteReports() {
	for (const { id } of await listReports()) {
		await remove(id);
	}
}

/** Keep notes of this match. Every entry is written by itself, so a crash loses at most 5 seconds. */
export async function startReport(match) {
	const database = await open();
	const id = Date.now();
	await done(database.transaction('matches', 'readwrite').objectStore('matches').put({ id, ...match }));
	for (const { id: old } of (await listReports()).slice(KEEP_MATCHES)) {
		await remove(old);
	}
	const counts = new Map();
	let total = 0;
	return {
		id,
		/** @param {string} who the player's id in this room ("host" for the host) */
		add(who, name, entry) {
			const count = (counts.get(who) ?? 0) + 1;
			counts.set(who, count);
			if (count <= MAX_ENTRIES && ++total <= MAX_TOTAL) {
				database.transaction('entries', 'readwrite').objectStore('entries').add({ match: id, who, name, entry });
			}
		},
	};
}

/** One match as text: the file that is saved. */
export async function readReport(id) {
	const transaction = (await open()).transaction(['matches', 'entries']);
	const [match, entries] = await Promise.all([
		done(transaction.objectStore('matches').get(id)),
		done(transaction.objectStore('entries').index('match').getAll(id)),
	]);
	const players = {};
	for (const { who, name, entry } of entries) {
		players[who] ??= { name, entries: [] };
		players[who].name = name || players[who].name;
		players[who].entries.push(entry);
	}
	return JSON.stringify({ etjs: 'match report', version: 1, ...match, started: new Date(id).toISOString(), players });
}

/** Save it as a file. */
export async function saveReport(id) {
	const link = document.createElement('a');
	link.href = URL.createObjectURL(new Blob([await readReport(id)], { type: 'application/json' }));
	const local = new Date(id - new Date(id).getTimezoneOffset() * 60_000);
	link.download = `etjs-match-${local.toISOString().slice(0, 16).replace(/[T:]/g, '-')}.json`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
