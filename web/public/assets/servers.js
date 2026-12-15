// Live server list (from the gateway's /api/servers) and ET colour-code rendering.

import { serverUrl, siteUrl } from '../site.js';

// ET colour table, indexed by (code - '0') & 31.
const ET_COLORS = [
	'#000000', '#ff0000', '#00ff00', '#ffff00', '#0000ff', '#00ffff', '#ff00ff', '#ffffff',
	'#ff7f00', '#7f7f7f', '#bfbfbf', '#bfbfbf', '#007f00', '#7f7f00', '#00007f', '#7f0000',
	'#7f3f00', '#ff9919', '#007f7f', '#7f007f', '#007fff', '#7f00ff', '#3399cc', '#ccffcc',
	'#006633', '#ff0033', '#b21919', '#993300', '#cc9933', '#999933', '#ffffbf', '#ffff7f',
];

/** Strips ^x colour codes. */
export function stripColors(text) {
	return String(text).replace(/\^[^^]/g, '').replace(/\^\^/g, '^');
}

/**
 * Renders a name with ET colour codes into `el`.
 * @param {'paper'|'dark'} surface paper darkens bright colours, dark lifts dark ones
 */
export function renderColored(el, text, surface = 'dark') {
	el.textContent = '';
	const re = /\^([^^])/g;
	let color = null;
	let last = 0;
	const push = (chunk) => {
		if (!chunk) {
			return;
		}
		const span = document.createElement('span');
		span.textContent = chunk;
		if (color) {
			span.style.color = surface === 'paper'
				? `color-mix(in srgb, ${color} 55%, #2a2418)`
				: `color-mix(in srgb, ${color} 80%, #e9e3d1)`;
		}
		el.append(span);
	};
	for (const match of String(text).matchAll(re)) {
		push(text.slice(last, match.index));
		color = ET_COLORS[(match[1].charCodeAt(0) - 48) & 31];
		last = match.index + match[0].length;
	}
	push(text.slice(last));
	if (!el.textContent.trim()) {
		el.textContent = '(unnamed server)';
	}
}

/** Why a server can't be joined from the browser, or '' if it can. */
export function incompatibility(server, version) {
	if (server.reason || isFlaggedLocally(server.addr)) {
		return 'Modified game';
	}
	// also true for older versions we ship game code for
	if (server.compatible) {
		return '';
	}
	if (server.password) {
		return 'Password';
	}
	if (server.game !== 'legacy') {
		return server.game || 'Unknown mod';
	}
	if (server.version !== version) {
		return `Legacy ${server.version || '?'}`;
	}
	return '';
}

// The page heads preload /api/servers; this request picks that response up.
// "no-cache" revalidates with the list's ETag, so an unchanged list is a 304.
export async function fetchServers() {
	const response = await fetch(serverUrl('api/servers'), { cache: 'no-cache' });
	if (!response.ok) {
		throw new Error(`server list: HTTP ${response.status}`);
	}
	return response.json();
}

export function playUrl(addr) {
	return siteUrl(`play/?connect=${encodeURIComponent(addr)}`);
}

// The home page's Join button: the play page then starts right away if it can.
// Kept in the tab, not in the link, so a link from elsewhere never starts a game.
const JOIN_KEY = 'etjs.join';

export function rememberJoin(addr) {
	sessionStorage.setItem(JOIN_KEY, addr);
}

/** The server just picked on the home page, or ''. Answers once. */
export function takeJoin() {
	const addr = sessionStorage.getItem(JOIN_KEY) ?? '';
	sessionStorage.removeItem(JOIN_KEY);
	return addr;
}

// Servers this browser found running modified game code (the engine reports
// them on connect). Kept for a day: a server may change its setup.
const FLAGS_KEY = 'etjs.incompatible';
const FLAG_TTL_MS = 24 * 60 * 60_000;

function readFlags() {
	try {
		const flags = JSON.parse(localStorage.getItem(FLAGS_KEY) ?? '{}');
		return flags && typeof flags === 'object' ? flags : {};
	} catch {
		return {};
	}
}

export function isFlaggedLocally(addr) {
	const at = readFlags()[addr];
	return typeof at === 'number' && Date.now() - at < FLAG_TTL_MS;
}

export function flagLocally(addr) {
	const now = Date.now();
	const flags = Object.fromEntries(Object.entries(readFlags()).filter(([, at]) => now - at < FLAG_TTL_MS));
	flags[addr] = now;
	localStorage.setItem(FLAGS_KEY, JSON.stringify(flags));
}
