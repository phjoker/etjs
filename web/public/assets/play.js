// Play page: pick a name and a browser-ready server, then start the engine.

import { isValidPassword, isValidServerAddress, sanitizeName, startETJS } from '../etjs.js';
import { findGameFiles } from '../game-files.js';
import { siteUrl } from '../site.js';
import { fetchServers, flagLocally, isFlaggedLocally, playUrl, rememberJoin, renderColored, stripColors, takeJoin } from './servers.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
if (params.has('debug')) {
	document.body.classList.add('debug');
}
$('canvas').addEventListener('contextmenu', (event) => event.preventDefault());

const TIPS = [
	['Medics', ' can revive fallen teammates. Look for the needle icon.'],
	['Engineers', ' plant dynamite on objectives. Defend it until it blows.'],
	['Field Ops', ' hand out ammo. Teammates will thank you.'],
	['Covert Ops', ' can steal an enemy uniform from a fallen soldier.'],
	['L', ' opens the Limbo menu in game, to change team or class.'],
	['~', ' opens the console. Type /reconnect if you drop.'],
	['Click', ' the game to capture the mouse. Esc releases it.'],
];
{
	const [strong, rest] = TIPS[Math.floor(Math.random() * TIPS.length)];
	const b = document.createElement('b');
	b.textContent = strong;
	$('tip').append('Tip: ', b, rest);
}

// A shared link may carry ?connect=. Only a plain address is accepted: the
// value ends up on the engine command line.
const requested = params.get('connect')?.trim() ?? '';
// an invite to a private game carries its password
const requestedPassword = params.get('password') ?? '';
const linkPassword = isValidPassword(requestedPassword) ? requestedPassword : '';
const requestedValid = isValidServerAddress(requested);
const savedName = sanitizeName(localStorage.getItem('etjs.name') ?? '');
$('name').value = savedName || `Recruit ${1000 + Math.floor(Math.random() * 9000)}`;
if (requestedValid) {
	$('server').value = requested;
}

function note(text) {
	const p = document.createElement('p');
	p.className = 'picks-note';
	p.textContent = text;
	$('picks').replaceChildren(p);
	$('custom').open = true;
}

function selectedServer() {
	const custom = $('server').value.trim();
	if ($('custom').open && custom) {
		return custom;
	}
	return document.querySelector('input[name="server"]:checked')?.value ?? custom;
}

function addPick(list, server) {
	const label = document.createElement('label');
	label.className = 'pick';
	const radio = document.createElement('input');
	radio.type = 'radio';
	radio.name = 'server';
	radio.value = server.addr;
	const text = document.createElement('span');
	const name = document.createElement('span');
	name.className = 'name';
	renderColored(name, server.name, 'paper');
	const meta = document.createElement('span');
	meta.className = 'meta';
	meta.textContent = `${server.map} · ${server.addr}`;
	text.append(name, meta);
	const count = document.createElement('span');
	count.className = 'count';
	const small = document.createElement('small');
	small.textContent = `${server.bots ? ` +${server.bots} bots` : ''} / ${server.max}`;
	count.append(String(server.humans), small);
	label.append(radio, text, count);
	list.append(label);
	return radio;
}

// Server list with filters. Only browser-ready servers are offered: stock
// ET: Legacy at our version, no password, not found running modified code.
let readyServers = [];
const FILTERS_KEY = 'etjs.filters';
{
	try {
		const saved = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}');
		if (typeof saved.players === 'boolean') {
			$('filter-players').checked = saved.players;
		}
		if (typeof saved.full === 'boolean') {
			$('filter-full').checked = saved.full;
		}
	} catch {
		// keep defaults
	}
}

function matchesFilters(server) {
	if (server.addr === requested) {
		return true; // a shared link's server always shows
	}
	if ($('filter-players').checked && server.humans === 0) {
		return false;
	}
	if ($('filter-full').checked && server.players >= server.max) {
		return false;
	}
	const text = $('filter-text').value.trim().toLowerCase();
	if (text) {
		const haystack = `${stripColors(server.name)} ${server.map} ${server.addr}`.toLowerCase();
		return haystack.includes(text);
	}
	return true;
}

function renderServers() {
	const picks = $('picks');
	const previous = selectedServer();
	const shown = readyServers.filter(matchesFilters);
	$('filter-count').textContent = `${shown.length} of ${readyServers.length}`;
	if (shown.length === 0) {
		const p = document.createElement('p');
		p.className = 'picks-note';
		p.textContent = readyServers.length
			? 'No servers match these filters.'
			: 'No browser-ready servers reported yet. Enter an address below.';
		picks.replaceChildren(p);
		return;
	}
	picks.textContent = '';
	let match = null;
	for (const server of shown.slice(0, 60)) {
		const radio = addPick(picks, server);
		if (server.addr === previous || (!match && server.addr === requested)) {
			match = radio;
		}
	}
	// default: the best front, most real players
	(match ?? picks.querySelector('input')).checked = true;
}

for (const id of ['filter-players', 'filter-full']) {
	$(id).addEventListener('change', () => {
		localStorage.setItem(FILTERS_KEY, JSON.stringify({ players: $('filter-players').checked, full: $('filter-full').checked }));
		renderServers();
	});
}
$('filter-text').addEventListener('input', renderServers);
// Enter in the search box should not deploy
$('filter-text').addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		event.preventDefault();
	}
});

let serverRetries = 0;
async function loadServers() {
	try {
		const data = await fetchServers();
		// HQ has just started and has no list yet: try again shortly
		if (data.servers.length === 0 && serverRetries++ < 10) {
			$('filter-count').textContent = 'Loading servers…';
			setTimeout(loadServers, 2000);
			return;
		}
		readyServers = data.servers.filter((s) => s.compatible && isValidServerAddress(s.addr) && !isFlaggedLocally(s.addr));
		renderServers();
		if (requestedValid && !readyServers.some((s) => s.addr === requested)) {
			$('custom').open = true;
		}
		if (readyServers.length === 0) {
			$('custom').open = true;
		}
	} catch {
		note('Server list unavailable. Enter an address below.');
	}
}
loadServers();

// Invite: once in a server, one click copies a link that brings friends to
// the same server. The address bar carries it too.
let currentServer = null;
function setCurrentServer(address) {
	currentServer = address && isValidServerAddress(address) ? address : null;
	$('invite').hidden = !currentServer;
	$('servers').hidden = !currentServer;
	if (!currentServer) {
		$('invite-box').hidden = true;
	}
	const url = new URL(location.href);
	if (currentServer) {
		url.searchParams.set('connect', currentServer);
	} else {
		url.searchParams.delete('connect');
	}
	history.replaceState(null, '', url);
}
function inviteLink() {
	const password = currentServer === requested && linkPassword ? `&password=${encodeURIComponent(linkPassword)}` : '';
	return siteUrl(`play/?connect=${encodeURIComponent(currentServer)}${password}`);
}
$('invite').addEventListener('click', async () => {
	if (!currentServer) {
		return;
	}
	const link = inviteLink();
	$('invite-link').value = link;
	$('invite-box').hidden = false;
	$('invite-link').select();
	try {
		await navigator.clipboard.writeText(link);
		$('invite-label').textContent = 'Link copied';
	} catch {
		$('invite-label').textContent = 'Copy the link';
	}
	setTimeout(() => {
		$('invite-label').textContent = 'Invite';
	}, 2500);
});
// close the invite box when going back to the game
$('canvas').addEventListener('mousedown', () => {
	$('invite-box').hidden = true;
});
$('capture').addEventListener('click', () => {
	$('invite-box').hidden = true;
});

// Sound: one button and Alt+M, remembered between visits.
let muted = localStorage.getItem('etjs.muted') === '1';
function setMuted(on) {
	muted = on;
	localStorage.setItem('etjs.muted', on ? '1' : '0');
	$('sound').setAttribute('aria-pressed', String(on));
	$('sound').title = `${on ? 'Unmute' : 'Mute'} sound (Alt+M)`;
	$('sound-label').textContent = on ? 'Muted' : 'Sound on';
	window.etl?.etjsSetMuted?.(on);
}
setMuted(muted);
$('sound').addEventListener('click', () => {
	setMuted(!muted);
	$('canvas').focus();
});
// capture phase, so the game never sees the shortcut
addEventListener('keydown', (event) => {
	if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM') {
		event.preventDefault();
		event.stopImmediatePropagation();
		setMuted(!muted);
	}
}, true);

// Full screen: one button and Alt+Enter (the desktop game's shortcut). In
// Chromium browsers, keyboard lock then sends Esc to the game instead of
// releasing the mouse; holding Esc still leaves full screen.
const canLockEscape = Boolean(navigator.keyboard?.lock);
async function toggleFullscreen() {
	try {
		if (document.fullscreenElement) {
			await document.exitFullscreen();
			return;
		}
		await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
		await navigator.keyboard?.lock?.(['Escape']);
	} catch (error) {
		console.debug('full screen refused:', error?.message ?? error);
	}
}
document.addEventListener('fullscreenchange', () => {
	const on = Boolean(document.fullscreenElement);
	if (!on) {
		navigator.keyboard?.unlock?.();
	}
	$('fullscreen').setAttribute('aria-pressed', String(on));
	$('fullscreen-label').textContent = on ? 'Window' : 'Full screen';
	$('fullscreen').title = `${on ? 'Leave full screen' : 'Full screen'} (Alt+Enter)`;
	updateCaptureHint();
});
$('fullscreen').addEventListener('click', () => {
	toggleFullscreen();
	$('canvas').focus();
});
addEventListener('keydown', (event) => {
	if (event.altKey && !event.ctrlKey && !event.metaKey && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
		event.preventDefault();
		event.stopImmediatePropagation();
		toggleFullscreen();
	}
}, true);

// Mouse capture: when the browser let go of the mouse (Esc, another tab or
// app) but the game still wants it, cover the game. The click that brings the
// mouse back lands on this cover, not in the game, so it never fires a shot.
function updateCaptureHint() {
	const escapeKept = canLockEscape && document.fullscreenElement;
	$('capture-hint').textContent = escapeKept
		? 'The mouse stays in the game. Esc opens the game menu.'
		: canLockEscape
			? 'Esc releases the mouse in a window. Play in full screen (Alt+Enter) and Esc stays in the game.'
			: 'This browser always releases the mouse on Esc. Click to return.';
}
updateCaptureHint();
// Some browsers (embedded browsers, some kiosk setups) never allow capture.
// Then the cover would block the game for good, so step aside and let the
// game run with the normal mouse. A temporary refusal (Chrome refuses for
// about a second after Esc) keeps the cover with a "try again" hint.
let captureUnavailable = !HTMLCanvasElement.prototype.requestPointerLock;
let captureFailures = 0;
function resumeCapture() {
	$('canvas').focus();
	const result = $('canvas').requestPointerLock();
	result?.catch?.(() => {});
}
function captureRefused(error) {
	captureFailures++;
	const permanent = /root document|not (?:allowed|supported)|sandbox/i.test(error.message) || error.name === 'NotSupportedError';
	if (permanent || captureFailures >= 3) {
		captureUnavailable = true;
		$('capture').hidden = true;
		console.info('mouse capture unavailable in this browser:', error.name, error.message);
		return;
	}
	$('capture-hint').textContent = 'The browser needs a moment after Esc. Click again.';
}
$('capture').addEventListener('click', resumeCapture);
$('canvas').addEventListener('etjs:capture', (event) => {
	const { wanted, locked, error } = event.detail;
	if (locked) {
		captureFailures = 0;
		updateCaptureHint();
	}
	if (error && wanted && !locked) {
		captureRefused(error);
	}
	$('capture').hidden = captureUnavailable || !wanted || locked;
});

/**
 * The engine renders at the size chosen when it started. When the window
 * changes, shrink the canvas box to the same aspect ratio (centred) instead of
 * stretching the picture. The box itself is resized, not just the image, so
 * the mouse still lands where the menus are drawn.
 */
function keepAspect(canvas) {
	const fit = () => {
		if (!canvas.width || !canvas.height) {
			return;
		}
		const scale = Math.min(innerWidth / canvas.width, innerHeight / canvas.height);
		canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
		canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
	};
	addEventListener('resize', fit);
	// the engine may change the backing size (vid_restart)
	new MutationObserver(fit).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
	fit();
}

const logLines = [];
function log(line) {
	logLines.push(line);
	if (logLines.length > 400) {
		logLines.shift();
	}
	if (document.body.classList.contains('debug')) {
		$('log').textContent = logLines.join('\n');
		$('log').scrollTop = $('log').scrollHeight;
	} else {
		console.log(line);
	}
}

function showError(message) {
	$('loading').hidden = false;
	$('status').textContent = message;
	$('status').classList.add('error');
}

// A server whose game code we can't run: say so over the game's own error
// screen and offer the busiest server with a free slot.
async function offerAnotherServer(refused) {
	if (document.pointerLockElement) {
		document.exitPointerLock();
	}
	$('refused').hidden = false;
	$('refused-list').focus();
	const { servers } = await fetchServers();
	const next = servers.find((s) => s.compatible && s.addr !== refused && s.players < s.max
		&& isValidServerAddress(s.addr) && !isFlaggedLocally(s.addr));
	if (!next) {
		return;
	}
	renderColored($('refused-name'), next.name, 'paper');
	$('refused-meta').textContent = `${next.map} · ${next.humans} playing${next.bots ? `, ${next.bots} bots` : ''}`;
	$('refused-join').onclick = () => {
		// a fresh page: the game files are stored, so this goes straight in
		rememberJoin(next.addr);
		location.assign(playUrl(next.addr));
	};
	$('refused-next').hidden = false;
	$('refused-join').hidden = false;
	$('refused-join').focus();
}

// Game files: in this browser, on this site's server, or (first visit) still
// to be downloaded, which needs their license accepted.
let gameFiles = null;
async function checkGameFiles() {
	const found = await findGameFiles();
	if (found.needsLicense && $('supplies').hidden) {
		await showLicense(found);
	}
	gameFiles = found;
}

async function showLicense(found) {
	const response = await fetch(siteUrl('assets/ET-EULA.txt'));
	if (!response.ok) {
		throw new Error(`License text unavailable (HTTP ${response.status})`);
	}
	$('license').textContent = await response.text();
	$('supplies-size').textContent = String(Math.round(found.total / 1e6));
	$('supplies-source').textContent = new URL(found.files[0].url).host;
	$('supplies-unstored').hidden = found.canStore;
	$('supplies').hidden = false;
	$('go').textContent = 'Accept & deploy';
}

$('enlist').addEventListener('submit', async (event) => {
	event.preventDefault();
	// the license was on the page when the button was clicked
	const licenseAcceptedOnClick = !$('supplies').hidden;
	const name = sanitizeName($('name').value);
	const server = selectedServer();
	if (!name) {
		showError('Pick a soldier name (quotes, + and ; are not allowed).');
		$('name').focus();
		return;
	}
	if (server && !isValidServerAddress(server)) {
		showError('That server address doesn’t look right. Use host or host:port, e.g. 1.2.3.4:27960.');
		$('server').focus();
		return;
	}
	$('name').value = name;
	localStorage.setItem('etjs.name', name);
	$('go').disabled = true;
	$('loading').hidden = false;
	$('status').classList.remove('error');
	try {
		if (!gameFiles) {
			// the check at page load failed or is still running
			await checkGameFiles();
		}
		if (gameFiles.needsLicense && !licenseAcceptedOnClick) {
			throw new Error('Please read the license above, then choose Accept & deploy.');
		}
		window.etl = await startETJS({
			canvas: $('canvas'),
			gameFiles,
			licenseAccepted: licenseAcceptedOnClick,
			name,
			connect: server || undefined,
			password: server === requested ? linkPassword : '',
			muted,
			onStatus: (text) => {
				$('status').textContent = text;
			},
			onProgress: (fraction) => {
				$('bar').style.width = `${Math.round(Math.min(1, fraction) * 100)}%`;
			},
			onLog: log,
			onServer: setCurrentServer,
			onIncompatible: (address) => {
				flagLocally(address);
				setCurrentServer(null);
				offerAnotherServer(address).catch((error) => console.warn('server list:', error));
			},
		});
		$('deploy').remove();
		keepAspect($('canvas'));
		$('canvas').focus();
	} catch (error) {
		console.error(error);
		showError(`Error: ${error.message}`);
		$('go').disabled = false;
	}
});

// Coming from a Join button on the home page with everything in place: go.
const joined = takeJoin();
checkGameFiles()
	.then(() => {
		if (requestedValid && joined === requested && savedName && !gameFiles.needsLicense) {
			$('enlist').requestSubmit();
		}
	})
	.catch((error) => {
		// checked again on Deploy
		console.warn('game files:', error);
	});
