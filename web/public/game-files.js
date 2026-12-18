// The original game packs (etmain/pak0-2.pk3): found, downloaded once and kept
// in the browser.
//
// An etjs server may have them in a local folder (/data/manifest.json).
// Otherwise the browser gets them itself from the mirror in config.js: the
// unmodified files of the free 2003 release, checked against known hashes.
// They aren't open source; players accept id Software's license first.

import { config } from './config.js';
import { OWN_SERVER, serverUrl } from './site.js';

const CACHE = 'etjs-data-v2';
const OLD_CACHES = ['etjs-data-v1'];
const MAX_FAILURES = 5;
const STORE_CHUNK = 1024 * 1024;

export const RELEASE_FILES = [
	{ path: 'etmain/pak0.pk3', size: 228138631, sha256: '712966b20e06523fe81419516500e499c86b2b4fec823856ddbd333fcb3d26e5' },
	{ path: 'etmain/pak1.pk3', size: 51616, sha256: '5610fd749024405b4425a7ce6397e58187b941d22092ef11d4844b427df53e5d' },
	{ path: 'etmain/pak2.pk3', size: 89910, sha256: 'a48ab749a1a12ab4d9137286b1f23d642c29da59845b2bafc8f64e052cf06f3e' },
];

/** The packs as downloaded from a mirror's base address. */
export function mirrorFiles(base) {
	return RELEASE_FILES.map((file) => ({ ...file, url: new URL(file.path, base).href, version: file.sha256.slice(0, 16) }));
}

const cacheKey = (file) => `${file.url}?v=${encodeURIComponent(file.version ?? file.size)}`;

async function openCache() {
	if (!('caches' in globalThis)) {
		return null; // needs https (or localhost)
	}
	try {
		for (const name of OLD_CACHES) {
			await caches.delete(name);
		}
		return await caches.open(CACHE);
	} catch {
		return null; // e.g. storage disabled in private browsing
	}
}

/** The packs this site's own etjs server has, or [] if none. */
async function serverFiles() {
	if (!OWN_SERVER) {
		return [];
	}
	const response = await fetch(serverUrl('data/manifest.json'), { cache: 'no-cache' });
	if (!response.ok) {
		throw new Error(`Game data list unavailable (HTTP ${response.status})`);
	}
	const { files } = await response.json();
	if (!Array.isArray(files) || !files.some((f) => f.path === 'etmain/pak0.pk3')) {
		return [];
	}
	for (const file of files) {
		if (!/^[a-z0-9_]+\/[A-Za-z0-9_.-]+\.pk3$/.test(file.path)) {
			throw new Error(`Unexpected game data file "${file.path}"`);
		}
	}
	return files.map((file) => ({ ...file, url: serverUrl(file.url) }));
}

/**
 * Where the game files come from and whether this browser has them already.
 * @returns {Promise<{files: object[], total: number, cached: boolean, needsLicense: boolean, canStore: boolean}>}
 */
export async function findGameFiles() {
	let files = await serverFiles();
	const fromMirror = files.length === 0;
	if (fromMirror) {
		files = mirrorFiles(config.gameFiles);
	}
	const cache = await openCache();
	const stored = cache ? await Promise.all(files.map((file) => cache.match(cacheKey(file)).catch(() => undefined))) : [];
	const cached = stored.length > 0 && stored.every(Boolean);
	return {
		files,
		total: files.reduce((sum, file) => sum + file.size, 0),
		cached,
		needsLicense: fromMirror && !cached,
		canStore: Boolean(cache),
	};
}

/** A pack this browser already keeps, or null. Never downloads anything. */
export async function storedPack(path) {
	const { files, cached } = await findGameFiles();
	const file = cached && files.find((one) => one.path === path);
	const response = file && await (await openCache()).match(cacheKey(file));
	return response ? response.blob() : null;
}

/** Fill `out` from a response body, starting at `offset`. Returns where it stopped. */
async function readInto(out, offset, response, onBytes) {
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			return;
		}
		if (offset + value.byteLength > out.byteLength) {
			await reader.cancel();
			throw Object.assign(new Error('file is larger than expected'), { fatal: true });
		}
		out.set(value, offset);
		offset += value.byteLength;
		onBytes(value.byteLength);
	}
}

/**
 * Download a file into one buffer. A dropped connection continues where it
 * stopped; it gives up after several attempts in a row without progress.
 */
export async function download(file, onBytes, { retryMs = 1000 } = {}) {
	const out = new Uint8Array(file.size);
	let offset = 0;
	const count = (n) => {
		offset += n;
		onBytes(n);
	};
	for (let failures = 0; offset < file.size;) {
		const before = offset;
		try {
			const response = await fetch(file.url, {
				cache: 'no-store',
				credentials: 'omit',
				headers: offset ? { Range: `bytes=${offset}-` } : {},
			});
			if (!response.ok || !response.body) {
				// asking again won't help when the file isn't there
				throw Object.assign(new Error(`HTTP ${response.status} for ${file.path}`), { fatal: response.status < 500 && response.status !== 429 });
			}
			if (offset && response.status !== 206) {
				onBytes(-offset); // no partial downloads here: start over
				offset = 0;
			}
			await readInto(out, offset, response, count);
			if (offset < file.size) {
				throw new Error(`incomplete download (${offset} of ${file.size} bytes)`);
			}
		} catch (error) {
			failures = offset > before ? 1 : failures + 1;
			if (error.fatal || failures >= MAX_FAILURES) {
				throw error;
			}
			await new Promise((resolve) => setTimeout(resolve, retryMs * failures));
		}
	}
	return out;
}

/** Refuse a file that isn't the released one. */
export async function verify(file, bytes) {
	if (!file.sha256 || !globalThis.crypto?.subtle) {
		return; // crypto.subtle needs https (or localhost)
	}
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
	if (hex !== file.sha256) {
		throw new Error(`${file.path} is not the original file. Nothing was installed.`);
	}
}

/** Store the bytes piece by piece, so a second copy of a large file is never in memory. */
async function store(cache, file, bytes) {
	let offset = 0;
	const body = new ReadableStream({
		pull(controller) {
			if (offset >= bytes.byteLength) {
				controller.close();
				return;
			}
			controller.enqueue(bytes.slice(offset, offset + STORE_CHUNK));
			offset += STORE_CHUNK;
		},
	});
	await cache.put(cacheKey(file), new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } }));
}

async function loadFile(cache, file, onBytes) {
	const cached = cache ? await cache.match(cacheKey(file)).catch(() => undefined) : undefined;
	if (cached) {
		let read = 0;
		const bytes = new Uint8Array(file.size);
		try {
			await readInto(bytes, 0, cached, (n) => {
				read += n;
				onBytes(n);
			});
			if (read === file.size) {
				return bytes;
			}
		} catch {
			// damaged entry
		}
		onBytes(-read);
		await cache.delete(cacheKey(file)).catch(() => {});
	}
	const bytes = await download(file, onBytes);
	await verify(file, bytes);
	if (cache) {
		await store(cache, file, bytes).catch((error) => console.warn(`not kept: ${file.path}`, error));
	}
	return bytes;
}

/** Drop stored files that are no longer in use. */
async function prune(cache, files) {
	const keep = new Set(files.map((file) => new URL(cacheKey(file), location.href).href));
	for (const request of await cache.keys()) {
		if (!keep.has(request.url)) {
			await cache.delete(request);
		}
	}
}

/**
 * Load the files findGameFiles() found, from this browser or the network.
 * @returns {Promise<[string, Uint8Array][]>} path and contents
 */
export async function loadGameFiles({ files }, onBytes = () => {}) {
	const cache = await openCache();
	const loaded = [];
	for (const file of files) {
		loaded.push([file.path, await loadFile(cache, file, onBytes)]);
	}
	if (cache) {
		prune(cache, files).catch(() => {});
		// ask the browser not to clear them when the disk fills up
		if (!/firefox/i.test(navigator.userAgent)) {
			// Firefox asks the player, and gives the game no mouse until they answer
			navigator.storage?.persist?.().catch(() => {});
		}
	}
	return loaded;
}
