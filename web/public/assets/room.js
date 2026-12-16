// Room page: create a private match that runs in this browser, or join a
// friend's through their link (/room/#code).

import { config } from '../config.js';
import { prepareFiles, sanitizeName, startETJS } from '../etjs.js';
import { findGameFiles } from '../game-files.js';
import { graphicsCard, PICTURES } from '../graphics.js';
import { findFormat, findMap, FORMATS, MAPS, VOTES } from '../rooms/formats.js';
import { joinRoom } from '../rooms/guest.js';
import { openRoom } from '../rooms/host.js';
import { HOST_ADDRESS, PORT } from '../rooms/packets.js';
import { randomId } from '../rooms/peer.js';
import { codeFromHash, newCode } from '../rooms/secret.js';
import { siteUrl } from '../site.js';
import { copyInvite, isMuted, keepAspect, log, showError, showLicense } from './game-ui.js';

const $ = (id) => document.getElementById(id);
const network = config.rooms;

// What this tab remembers of its room, so a reload brings it back: for the
// host { host: true, code, map, format }, for a guest { code, id, joined }.
const MEMORY = 'etjs.room';
function recall() {
	try {
		return JSON.parse(sessionStorage.getItem(MEMORY)) ?? {};
	} catch {
		return {};
	}
}
const remember = (value) => sessionStorage.setItem(MEMORY, JSON.stringify(value));

/** Keep a place in a room for this tab. False if another tab has it. */
async function claim(place) {
	if (!navigator.locks) {
		return true;
	}
	const take = () => new Promise((resolve) => {
		navigator.locks.request(`etjs room ${place}`, { ifAvailable: true }, (lock) => {
			resolve(Boolean(lock));
			return lock && new Promise(() => {}); // until the tab closes
		}).catch(() => resolve(true));
	});
	if (await take()) {
		return true;
	}
	await new Promise((resolve) => setTimeout(resolve, 500)); // after a reload the old page may still have it
	return take();
}

const linkCode = codeFromHash(location.hash);
let before = recall();
// "Duplicate tab" copies what a tab remembers. The copy is a new player.
if (linkCode && before.code === linkCode && !await claim(`${linkCode} ${before.host ? 'host' : before.id}`)) {
	before = {};
}
const hosting = !linkCode || (before.host === true && before.code === linkCode);
const code = linkCode || newCode();
addEventListener('hashchange', () => {
	if (codeFromHash(location.hash) !== code) {
		location.reload(); // another room's link was pasted
	}
});

$('name').value = sanitizeName(localStorage.getItem('etjs.name') ?? '') || `Recruit ${1000 + Math.floor(Math.random() * 9000)}`;

// the form goes away when the game starts, the messages about the room don't
const [roomInfo, roomMatch, roomPlayers, roomPing] = [$('room-info'), $('room-match'), $('room-players'), $('room-ping')];

const describe = ({ map, format }) => `${findFormat(format).id} · ${findMap(map).name}`;
let playing = false;
let room = null;

// ---------------------------------------------------------------- the panel

function showPlayers(names) {
	$('panel-players').replaceChildren(...names.map((name) => {
		const item = document.createElement('li');
		item.textContent = name;
		return item;
	}));
}
$('room-button').addEventListener('click', () => {
	const open = $('room-panel').hidden;
	$('room-panel').hidden = !open;
	$('room-button').setAttribute('aria-expanded', String(open));
});
function closePanel() {
	$('room-panel').hidden = true;
	$('room-button').setAttribute('aria-expanded', 'false');
}
function backToGame() {
	closePanel();
	$('canvas').focus();
}
$('canvas').addEventListener('mousedown', closePanel);
$('capture').addEventListener('click', closePanel);
$('invite').addEventListener('click', () => copyInvite(siteUrl(`room/#${code}`)));

for (const { name, command } of VOTES) {
	$('vote-what').append(new Option(name, command));
}
$('vote').addEventListener('submit', (event) => {
	event.preventDefault();
	const command = window.etl.stringToNewUTF8($('vote-what').value);
	window.etl._Sys_EmscriptenCommand(command);
	window.etl._free(command);
	backToGame();
});

// ---------------------------------------------------------------- the picture

$('picture').append(...PICTURES.map(({ id, name }) => new Option(name, id)));
$('picture').value = PICTURES.some(({ id }) => id === localStorage.getItem('etjs.picture')) ? localStorage.getItem('etjs.picture') : 'auto';
$('picture').addEventListener('change', () => localStorage.setItem('etjs.picture', $('picture').value));
const card = graphicsCard();
$('slow-graphics').hidden = card !== 'software';

// ---------------------------------------------------------------- hosting

const match = { map: findMap(before.map).id, format: findFormat(before.format).id };

function addChips(list, name, options, selected) {
	for (const { id, label } of options) {
		const chip = document.createElement('label');
		chip.className = 'chip';
		const radio = document.createElement('input');
		radio.type = 'radio';
		radio.name = name;
		radio.value = id;
		radio.checked = id === selected;
		chip.append(radio, label);
		list.append(chip);
	}
}

function prepareHost() {
	addChips($('formats'), 'format', FORMATS.map(({ id }) => ({ id, label: id })), match.format);
	addChips($('maps'), 'map', MAPS.map(({ id, name }) => ({ id, label: name })), match.map);
	for (const { id, name } of MAPS) {
		$('match-map').append(new Option(name, id));
	}
	for (const { id } of FORMATS) {
		$('match-format').append(new Option(id, id));
	}
	$('go').textContent = linkCode ? 'Reopen room' : 'Create room';
	$('room-note').textContent = 'The match runs in your browser: keep this tab open, the room closes with it. You and your friends connect directly, so your computers see each other’s internet address.';
	$('host-advice').hidden = false;
}

let hostName = '';
let guests = [];
function showRoom() {
	$('panel-match').textContent = describe(match);
	$('match-map').value = match.map;
	$('match-format').value = match.format;
	showPlayers([hostName, ...guests.map(({ name }) => name || 'Someone is getting ready…')]);
}

async function host(name) {
	hostName = name;
	match.format = document.querySelector('input[name="format"]:checked').value;
	match.map = document.querySelector('input[name="map"]:checked').value;
	remember({ host: true, code, ...match });
	if (!linkCode) {
		claim(`${code} host`);
	}
	history.replaceState(null, '', `#${code}`);
	room ??= await openRoom({
		code,
		network,
		settings: { host: name, ...match },
		onGuests: (list) => {
			guests = list;
			showRoom();
		},
		onRelays: (connected) => {
			$('panel-warning').hidden = connected > 0;
			$('panel-warning').textContent = 'New friends can’t find the room right now: no meeting point answers. Trying again…';
		},
		onMatch: (voted) => {
			Object.assign(match, voted);
			remember({ host: true, code, ...match });
			showRoom();
		},
		onFailed: (reason) => showLost('The game server stopped', `Reload the page to open the room again. (${reason})`),
		onLog: (line) => log(`[server] ${line}`),
	});
	$('choices').inert = true;
	$('match').hidden = false;
	$('host-controls').hidden = false;
	$('room-button').hidden = false;
	$('invite').hidden = false;
	showRoom();
	addEventListener('pagehide', () => room.close());
	addEventListener('beforeunload', (event) => {
		if (guests.length) {
			event.preventDefault(); // "Leave site?": it ends the match for everyone
		}
	});
	return {
		onFiles: (packs, engineFiles) => {
			const [, assets] = engineFiles.find(([path]) => path.endsWith('etjs_legacy_assets.pk3'));
			room.startServer(packs.map(([path, bytes]) => [path, new Blob([bytes])]), assets.slice())
				.catch((error) => showError(`Error: ${error.message}`));
		},
		transport: room.connectGame,
	};
}

$('match').addEventListener('submit', (event) => {
	event.preventDefault();
	match.map = $('match-map').value;
	match.format = $('match-format').value;
	remember({ host: true, code, ...match });
	room.play(match);
	showRoom();
	backToGame();
});
$('host-controls').addEventListener('click', ({ target }) => {
	if (target.dataset.command) {
		room.command(target.dataset.command);
		backToGame();
	}
});

// ---------------------------------------------------------------- joining

const STATES = {
	searching: 'Looking for the room… The host must have it open.',
	connecting: 'Found it. Connecting to the host…',
	blocked: 'The host was found, but your networks won’t connect directly. Still trying. Another network (a phone hotspot, no VPN) or another friend as the host usually helps.',
	full: 'This room is full.',
	closed: 'If they come back, you rejoin automatically.',
};
let session = '';

function showLost(title, text, canCreate = false) {
	if (document.pointerLockElement) {
		document.exitPointerLock();
	}
	$('lost-title').textContent = title;
	$('lost-text').textContent = text;
	$('lost-new').hidden = !canCreate;
	$('lost').hidden = false;
}

/** How far away the host is: the group can still pick a better one. */
async function showPing() {
	const ping = await (await guestRoom).ping();
	if (playing || ping === null || !roomInfo.classList.contains('room-info--ready')) {
		return;
	}
	const verdict = ping < 50 ? 'great' : ping < 90 ? 'good' : ping < 140 ? 'playable' : 'slow: a host closer to you would help';
	roomPing.textContent = `${ping} ms to the host and back: ${verdict}.`;
}

function onState(state) {
	roomPing.textContent = '';
	roomInfo.classList.toggle('room-info--ready', state === 'connected');
	if (state === 'connected') {
		$('lost').hidden = true;
		return;
	}
	roomMatch.textContent = STATES[state];
	roomPlayers.textContent = '';
	if (playing) {
		const left = state === 'closed';
		showLost(left ? 'The host left the room' : 'Connection to the host lost', STATES[state], left);
	}
}

function onInfo(info) {
	if (session && info.session !== session && (playing || recall().joined)) {
		location.reload(); // the host restarted the room: join the new server
		return;
	}
	session = info.session;
	const players = (Array.isArray(info.players) ? info.players : []).slice(0, 30).map((name) => sanitizeName(name));
	roomMatch.textContent = describe(info);
	roomPlayers.textContent = players.length === 1 ? `${players[0]} is waiting for you.` : `In the room: ${players.join(', ')}`;
	$('panel-match').textContent = describe(info);
	showPlayers(players);
	if (!playing) {
		showPing().catch(() => {});
	}
}

function prepareGuest() {
	document.title = 'Join a room · etjs';
	$('stamp').textContent = 'Invited';
	$('title').textContent = 'Join the match';
	$('sub').textContent = 'A friend invited you to their room.';
	$('choices').remove();
	roomInfo.hidden = false;
	$('go').textContent = 'Join';
	$('room-note').textContent = 'The match runs in the host’s browser and you connect directly, so your computers see each other’s internet address. Only join rooms of people you know.';
	$('guest-advice').hidden = false;
	setInterval(() => !playing && showPing().catch(() => {}), 2000);
	const id = before.code === code && before.id ? before.id : randomId();
	const joined = before.code === code && before.joined === true;
	remember({ code, id, joined });
	if (id !== before.id) {
		claim(`${code} ${id}`);
	}
	return joinRoom({ code, network, id, onState, onInfo });
}

async function join(name) {
	room = await guestRoom;
	room.setName(name);
	remember({ ...recall(), joined: true });
	$('room-button').hidden = false;
	$('invite').hidden = false;
	return { transport: room.connectGame };
}

// ---------------------------------------------------------------- starting

const supported = 'RTCPeerConnection' in window && globalThis.crypto?.subtle;
let guestRoom = null;
if (hosting) {
	prepareHost();
} else if (supported) {
	guestRoom = prepareGuest();
	guestRoom.catch((error) => showError(`Error: ${error.message}`));
}

let gameFiles = null;
async function checkGameFiles() {
	const found = await findGameFiles();
	if (found.needsLicense && $('supplies').hidden) {
		await showLicense(found, hosting ? 'Accept & create room' : 'Accept & join');
	}
	gameFiles = found;
	if (found.cached) {
		prepareFiles(found); // while the player picks a map
	}
}

$('enlist').addEventListener('submit', async (event) => {
	event.preventDefault();
	// the license was on the page when the button was clicked
	const licenseAcceptedOnClick = !$('supplies').hidden;
	const name = sanitizeName($('name').value);
	if (!name) {
		showError('Pick a soldier name (quotes, + and ; are not allowed).');
		$('name').focus();
		return;
	}
	$('name').value = name;
	localStorage.setItem('etjs.name', name);
	$('go').disabled = true;
	$('loading').hidden = false;
	$('status').classList.remove('error');
	try {
		if (!gameFiles) {
			await checkGameFiles(); // the check at page load failed or is still running
		}
		if (gameFiles.needsLicense && !licenseAcceptedOnClick) {
			throw new Error(`Please read the license above, then choose ${$('go').textContent}.`);
		}
		const options = await (hosting ? host(name) : join(name));
		window.etl = await startETJS({
			canvas: $('canvas'),
			gameFiles,
			licenseAccepted: licenseAcceptedOnClick,
			name,
			connect: `${HOST_ADDRESS}:${PORT}`,
			muted: isMuted(),
			picture: $('picture').value,
			onStatus: (text) => {
				$('status').textContent = text;
			},
			onProgress: (fraction) => {
				$('bar').style.width = `${Math.round(Math.min(1, fraction) * 100)}%`;
			},
			onLog: log,
			...options,
		});
		playing = true;
		$('deploy').remove();
		keepAspect($('canvas'));
		$('canvas').focus();
	} catch (error) {
		console.error(error);
		showError(`Error: ${error.message}`);
		$('go').disabled = false;
	}
});

if (supported) {
	checkGameFiles()
		.then(() => {
			// back after a reload: straight into the match
			if (!gameFiles.needsLicense && (hosting ? linkCode : recall().joined)) {
				$('enlist').requestSubmit();
			}
		})
		.catch((error) => console.warn('game files:', error)); // checked again on the button
} else {
	$('go').disabled = true;
	showError('This browser can’t play in rooms. Use a current version of Chrome, Edge, Firefox or Safari, on a page with https.');
}
