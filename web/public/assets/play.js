// Play page: pick a name and a browser-ready server, then start the engine.

import { isValidPassword, isValidServerAddress, sanitizeName, startETJS } from '../etjs.js';
import { findGameFiles } from '../game-files.js';
import { siteUrl } from '../site.js';
import { copyInvite, isMuted, keepAspect, log, showError, showLicense } from './game-ui.js';
import { fetchServers, flagLocally, isFlaggedLocally, playUrl, rememberJoin, renderColored, stripColors, takeJoin } from './servers.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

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
$('invite').addEventListener('click', () => {
	if (!currentServer) {
		return;
	}
	copyInvite(inviteLink());
});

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
		await showLicense(found, 'Accept & deploy');
	}
	gameFiles = found;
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
			muted: isMuted(),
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
