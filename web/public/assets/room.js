// Room page: create a private match that runs in this browser, or join a
// friend's through their link (/room/#code).

import { config } from '../config.js';
import { prepareFiles, sanitizeName, startETJS } from '../etjs.js';
import { findGameFiles } from '../game-files.js';
import { graphicsCard, graphicsName, PICTURES } from '../graphics.js';
import { decode, keepConfigs, keptConfigs, MAX_SIZE, readConfigs, savedConfig } from '../player-config.js';
import { findFormat, findMap, FORMATS, MAPS, VOTES } from '../rooms/formats.js';
import { joinRoom } from '../rooms/guest.js';
import { openRoom } from '../rooms/host.js';
import { createIdentity } from '../rooms/identity.js';
import { HOST_ADDRESS, PORT } from '../rooms/packets.js';
import { deleteReports, listReports, saveReport, startReport, takeNotes } from '../rooms/report.js';
import { codeFromHash, newCode } from '../rooms/secret.js';
import { siteUrl } from '../site.js';
import { enterFullscreen, isTouch, keepScreenOn, showHorizontally } from '../stage.js';
import { startTouch } from '../touch.js';
import { copyInvite, isMuted, keepAspect, log, onMute, resumeCapture, showError, showLicense } from './game-ui.js';
import { lobbySound } from './ambience.js';
import { setupReports } from './report-problem.js';

const $ = (id) => document.getElementById(id);
const network = config.rooms;

// What this tab remembers of its room, so a reload brings it back: for the
// host { host: true, code, map, format }, for a guest { code, id, key, joined }:
// the key proves that the id is theirs (rooms/identity.js).
// After leaving the match also { left: why }: the page then waits for a click.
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
let guests = []; // the host's: who is connected
let inGame = []; // the host's: who the game server knows
let serverStopped = false; // the host's: there is nothing to go back to

// ---------------------------------------------------------------- the panel

function showPlayers(names) {
	$('panel-players').replaceChildren(...names.map((name) => {
		const item = document.createElement('li');
		item.textContent = name;
		return item;
	}));
}

const TEAM_NAMES = { axis: 'Axis', allies: 'Allies', spectator: 'watching' };
let chosen = -1; // the slot of the player the host wants to do something about
/** The host's list: choose a player to act as referee. */
function showReferee(players, waiting) {
	const focus = document.activeElement?.closest?.('#panel-players button')?.dataset;
	const held = focus && { ...focus };
	const button = (text, data) => {
		const element = document.createElement('button');
		element.type = 'button';
		element.textContent = text;
		Object.assign(element.dataset, data);
		return element;
	};
	const rows = players.map((player) => {
		const { slot, name, team, muted, host: isHost } = player;
		const item = document.createElement('li');
		const row = button(`${name || 'Unnamed'}${isHost ? ' (you)' : ''}`, { slot });
		row.className = 'player';
		row.setAttribute('aria-expanded', String(slot === chosen));
		const about = document.createElement('small');
		about.textContent = [TEAM_NAMES[team], muted && 'muted'].filter(Boolean).join(', ');
		row.append(about);
		item.append(row);
		if (slot === chosen) {
			const actions = document.createElement('div');
			actions.className = 'player__actions';
			actions.append(
				...team === 'axis' ? [] : [button('To Axis', { slot, action: 'axis' })],
				...team === 'allies' ? [] : [button('To Allies', { slot, action: 'allies' })],
				...team === 'spectator' ? [] : [button('Out of team', { slot, action: 'bench' })],
				...isHost ? [] : [
					button('Warn', { slot, action: 'warn' }),
					muted ? button('Unmute', { slot, action: 'unmute' }) : button('Mute', { slot, action: 'mute' }),
					button('Remove from room', { slot, action: 'kick' }),
				],
			);
			item.append(actions);
		}
		return item;
	});
	$('panel-players').replaceChildren(...rows, ...waiting.map((text) => {
		const item = document.createElement('li');
		item.textContent = text;
		return item;
	}));
	if (held) {
		// the list is made anew every time something changes
		[...$('panel-players').querySelectorAll('button')].find(({ dataset }) => dataset.slot === held.slot && dataset.action === held.action)?.focus();
	}
}
$('panel-players').addEventListener('click', ({ target }) => {
	const { slot, action } = target.closest('button')?.dataset ?? {};
	const player = inGame.find((one) => one.slot === Number(slot));
	if (!hosting || !player) {
		return;
	}
	if (!action) {
		chosen = chosen === player.slot ? -1 : player.slot;
	} else if (action !== 'kick' || confirm(`Remove ${player.name} from the room? They can't come back with this link in the same tab. Lock the room as well to keep them out for good.`)) {
		$('panel-refused').hidden = true;
		room.referee(action, player);
		chosen = -1;
	}
	showRoom();
});
$('room-button').addEventListener('click', () => {
	const open = $('room-panel').hidden;
	$('room-panel').hidden = !open;
	$('invite-box').hidden = true; // the same corner
	$('room-button').setAttribute('aria-expanded', String(open));
});
function closePanel() {
	$('room-panel').hidden = true;
	$('room-button').setAttribute('aria-expanded', 'false');
}
function backToGame() {
	closePanel();
	resumeCapture();
}
$('canvas').addEventListener('mousedown', closePanel);
$('canvas').addEventListener('etjs:capture', ({ detail }) => detail.locked && closePanel());
$('menu-room').addEventListener('click', () => {
	$('room-button').click();
	$('room-panel').querySelector('button, select')?.focus(); // nothing happens if it was closed
});
$('invite').addEventListener('click', () => copyInvite(siteUrl(`room/#${code}`)));

/** Run a command in this player's game. */
function runCommand(text) {
	const command = window.etl.stringToNewUTF8(text);
	window.etl._Sys_EmscriptenCommand(command);
	window.etl._free(command);
}

for (const { name, command } of VOTES) {
	$('vote-what').append(new Option(name, command));
}
$('vote').addEventListener('submit', (event) => {
	event.preventDefault();
	runCommand($('vote-what').value);
	backToGame();
});

// ---------------------------------------------------------------- leaving

// Leaving loads this page again. The browser then takes away everything of the
// match at once: the game, its sound, the match server and all connections.
let closing = false;
function startOver(memory) {
	closing = true;
	remember(memory);
	location.reload();
}

const whyLeft = (reason) => (/^Disconnected from server/i.test(reason) || !reason ? 'You left the match.' : `The game ended: ${reason.slice(0, 200)}`);

/** The player is out of the match: left through the menu, kicked, or an error. */
function onLeave(reason) {
	if (closing) {
		return;
	}
	if (document.pointerLockElement) {
		document.exitPointerLock();
	}
	if (serverStopped) {
		return; // the page says so already
	}
	if (!hosting) {
		// the host went away: come back when they do
		const waiting = !connected;
		const { id, key } = recall();
		startOver({ code, id, key, joined: waiting, ...!waiting && { left: whyLeft(reason) } });
	} else if (friendsPlaying().length) {
		// the match goes on, on this computer's server
		window.etl.etjsPause(true);
		$('left').hidden = false;
		showLeft();
		$('left-back').focus();
	} else {
		closeRoom(whyLeft(reason));
	}
}
const friendsPlaying = () => guests.filter(({ name }) => name);
function showLeft() {
	const friends = friendsPlaying().map(({ name }) => name);
	$('left-title').textContent = friends.length ? 'Your friends are still playing' : 'Everyone has left';
	$('left-text').textContent = friends.length
		? `You left, but the match runs on your computer, and ${friends.join(', ')} ${friends.length === 1 ? 'is' : 'are'} still in it. Keep this tab open until they are done, or close the room for everyone.`
		: 'Your room is still open, but nobody is in the match any more. Close it, and nothing keeps running.';
}
function closeRoom(why) {
	room.close();
	startOver({ host: true, code, ...match, left: why });
}
$('left-back').addEventListener('click', () => {
	$('left').hidden = true;
	window.etl.etjsPause(false);
	runCommand(`connect ${HOST_ADDRESS}:${PORT}`);
	$('canvas').focus();
});
$('left-close').addEventListener('click', () => closeRoom('You closed the room.'));
$('leave').addEventListener('click', () => {
	closePanel();
	runCommand('disconnect');
});

if (before.left && before.code === code) {
	$('notice').textContent = before.left;
	$('notice').hidden = false;
}

// ---------------------------------------------------------------- match reports

$('share').checked = localStorage.getItem('etjs.share') !== '0';
$('share').addEventListener('change', () => localStorage.setItem('etjs.share', $('share').checked ? '1' : '0'));

let report = null;
let notes = null;
async function startNotes(Module, name) {
	report = await startReport({ role: hosting ? 'host' : 'guest', map: match.map, format: match.format });
	$('report').hidden = false;
	notes = takeNotes({
		Module,
		graphics: graphicsName(),
		network: room.network,
		onEntry: (entry) => {
			report.add(hosting ? 'host' : 'me', name, entry);
			if (!hosting) {
				room.note(entry);
			}
		},
	});
}
document.querySelector('[data-do="lag"]').addEventListener('pointerdown', () => markLag());
let markedTimer = 0;
function markLag() {
	if (!notes) {
		return;
	}
	notes.mark();
	$('marked').hidden = false;
	clearTimeout(markedTimer);
	markedTimer = setTimeout(() => {
		$('marked').hidden = true;
	}, 1500);
}
// capture phase, so the game never sees the shortcut
addEventListener('keydown', (event) => {
	// on a Polish Mac this types an ł: not a shortcut while writing
	if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyL' && !event.target.closest?.('dialog')) {
		event.preventDefault();
		event.stopImmediatePropagation();
		markLag();
	}
}, true);
// The game's own warnings only: its log also has names and chat.
const WARNING = /^\s*\d*\s*(\[skipnotify\])?(WARNING|ERROR|Error|Sys_Error)\b/;
const nameField = $('name'); // the lobby leaves the page when the game starts
const statusLine = $('status');
setupReports({
	page: hosting ? 'room, host' : 'room, guest',
	details: () => {
		const lines = window.etjsLog().replace(/\x1b\[[\d;]*m|\^./g, '').split('\n').filter((line) => WARNING.test(line)).slice(-10);
		if (statusLine.classList.contains('error')) {
			lines.push(statusLine.textContent);
		}
		if (!$('lost').hidden) {
			lines.push(`${$('lost-title').textContent}: ${$('lost-text').textContent}`);
		}
		return { names: [nameField.value], messages: lines };
	},
});
$('report-save').addEventListener('click', () => saveReport(report.id).catch((error) => console.warn('report:', error)));

async function showReports() {
	const reports = await listReports();
	$('reports').hidden = reports.length === 0;
	$('reports-list').replaceChildren(...reports.map(({ id, role, map, format }) => {
		const item = document.createElement('li');
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = 'Save';
		button.addEventListener('click', () => saveReport(id).catch((error) => console.warn('report:', error)));
		item.append(`${new Date(id).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · ${describe({ map, format })} · ${role} `, button);
		return item;
	}));
}
$('reports-delete').addEventListener('click', () => deleteReports().then(showReports).catch((error) => console.warn('reports:', error)));
showReports().catch((error) => console.warn('reports:', error));

// ---------------------------------------------------------------- the picture

$('picture').append(...PICTURES.map(({ id, name }) => new Option(name, id)));
$('picture').value = PICTURES.some(({ id }) => id === localStorage.getItem('etjs.picture')) ? localStorage.getItem('etjs.picture') : 'auto';
$('picture').addEventListener('change', () => localStorage.setItem('etjs.picture', $('picture').value));
const card = graphicsCard();
$('slow-graphics').hidden = card !== 'software';
document.body.classList.toggle('touch-device', isTouch);
$('fullscreen').hidden = !document.documentElement.requestFullscreen; // iPhones
// the same setting before the match and, under "More", during it
let aim = Number(localStorage.getItem('etjs.aim')) || 5;
const aimSliders = document.querySelectorAll('.aim-speed');
for (const slider of aimSliders) {
	slider.value = aim;
	slider.addEventListener('input', () => {
		aim = Number(slider.value);
		localStorage.setItem('etjs.aim', aim);
		aimSliders.forEach((other) => { other.value = aim; });
	});
}

// ---------------------------------------------------------------- the player's own config

function tellConfig(...lines) {
	$('config-result').replaceChildren(...lines.filter(Boolean).map((text) => {
		const line = document.createElement('p');
		line.textContent = text;
		return line;
	}));
}
function showConfig() {
	const files = keptConfigs();
	$('config-remove').hidden = files.length === 0;
	if (!files.length) {
		tellConfig();
		return;
	}
	const { commands, leftOut, missing, outside } = readConfigs(files);
	tellConfig(
		`Loaded: ${files.map(({ name }) => name).join(', ')} (${commands} ${commands === 1 ? 'command' : 'commands'}).`,
		missing.length && `Not found: ${missing.join(', ')}. Your config uses ${missing.length === 1 ? 'it' : 'them'}: choose all files together.`,
		outside.length && `The match rules will change: ${outside.map(({ name, value, allowed }) => `${name} ${value} (allowed: ${allowed})`).join(', ')}.`,
		leftOut.length && leftOut.length <= 12 && `Left out, because the browser or the room decides: ${leftOut.join(', ')}.`,
	);
	if (leftOut.length > 12) { // a whole etconfig.cfg
		const list = document.createElement('details');
		const title = document.createElement('summary');
		title.textContent = `${leftOut.length} left out, because the browser or the room decides`;
		const names = document.createElement('p');
		names.textContent = leftOut.join(', ');
		list.append(title, names);
		$('config-result').append(list);
	}
}
$('config-load').addEventListener('click', () => $('config-file').click());
$('config-file').addEventListener('change', async () => {
	const chosen = [...$('config-file').files];
	$('config-file').value = ''; // so the same file can be chosen again after a change
	if (!chosen.length) {
		return;
	}
	try {
		if (chosen.some(({ size }) => size > MAX_SIZE)) {
			throw new Error('That file is too big for a config: 100 KB at most.');
		}
		const files = await Promise.all(chosen.map(async (file) => ({ name: file.name, text: decode(await file.arrayBuffer()) })));
		if (!readConfigs(files).commands) {
			throw new Error('There are no binds or settings in that file.');
		}
		keepConfigs(files);
		showConfig();
	} catch (error) {
		showConfig();
		tellConfig(error.message, keptConfigs().length && 'The config from before is still loaded.');
	}
});
$('config-remove').addEventListener('click', () => {
	keepConfigs([]);
	showConfig();
	tellConfig('Removed. Your settings from before it come back when the game starts.');
	$('config-load').focus();
});
$('config-save').addEventListener('click', async () => {
	// players share their configs: without passwords
	const text = (await savedConfig())?.replace(/^set[asu]? \S*password .*\n?/gim, '');
	if (!text) {
		tellConfig('Nothing to save yet: play once, then your settings are here.');
		return;
	}
	const link = document.createElement('a');
	link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
	link.download = 'etjs-config.cfg';
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
});
showConfig();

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
function showRoom() {
	$('panel-match').textContent = describe(match);
	$('match-map').value = match.map;
	$('match-format').value = match.format;
	const waiting = guests.filter(({ name }) => !name).map(() => 'Someone is getting ready…');
	if (inGame.length) {
		showReferee(inGame, waiting);
	} else {
		showPlayers([hostName, ...waiting]);
	}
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
			showLeft();
		},
		onPlayers: (players) => {
			inGame = players;
			if (!players.some(({ slot }) => slot === chosen)) {
				chosen = -1;
			}
			showRoom();
		},
		onRefused: (why) => {
			$('panel-refused').textContent = why;
			$('panel-refused').hidden = false;
			$('room-panel').hidden = false;
			$('room-button').setAttribute('aria-expanded', 'true');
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
		onNote: (who, guest, entry) => report?.add(who, guest, entry),
		onFailed: (reason) => {
			serverStopped = true;
			$('left').hidden = true;
			showLost('The game server stopped', `Reload the page to open the room again. (${reason})`, { canReload: true });
		},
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
		if (guests.length && !closing) {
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
		$('panel-refused').hidden = true;
		room.command(target.dataset.command);
		backToGame();
	}
});

$('lock-room').addEventListener('change', ({ target }) => room.setLocked(target.checked));

// ---------------------------------------------------------------- joining

const STATES = {
	searching: 'Looking for the room… The host must have it open.',
	connecting: 'Found it. Connecting to the host…',
	blocked: 'The host was found, but your networks won’t connect directly. Still trying. Another network (a phone hotspot, no VPN) or another friend as the host usually helps.',
	full: 'This room is full.',
	locked: 'The host has locked the room: nobody new can come in right now. Ask them to unlock it.',
	removed: 'The host removed you from this room.',
	closed: 'If they come back, you rejoin automatically.',
};
let session = '';
let connected = false;
let crashed = false;

function showLost(title, text, { canCreate = false, canReload = false } = {}) {
	if (document.pointerLockElement) {
		document.exitPointerLock();
	}
	$('lost-title').textContent = title;
	$('lost-text').textContent = text;
	$('lost-new').hidden = !canCreate;
	$('lost-reload').hidden = !canReload;
	$('lost').hidden = false;
	if (canReload || canCreate) {
		$(canReload ? 'lost-reload' : 'lost-new').focus();
	}
}
$('lost-reload').addEventListener('click', () => location.reload());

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
	connected = state === 'connected';
	roomInfo.classList.toggle('room-info--ready', connected);
	if (state === 'connected') {
		$('lost').hidden = !crashed;
		return;
	}
	roomMatch.textContent = STATES[state];
	roomPlayers.textContent = '';
	if (playing) {
		const left = state === 'closed' || state === 'removed';
		if (left) {
			window.etl?.etjsPause?.(true); // the page loads again when the host is back
		}
		showLost({ closed: 'The host left the room', removed: 'You are out of the room' }[state] ?? 'Connection to the host lost', STATES[state], { canCreate: left });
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
	Object.assign(match, { map: findMap(info.map).id, format: findFormat(info.format).id });
	showPlayers(players);
	if (!playing) {
		showPing().catch(() => {});
	}
}

async function prepareGuest() {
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
	const same = before.code === code;
	const identity = await createIdentity(same ? before.key : null);
	remember({ code, id: identity.id, key: identity.saved, joined: same && before.joined === true });
	if (identity.id !== before.id) {
		claim(`${code} ${identity.id}`);
	}
	return joinRoom({ code, network, identity, onState, onInfo });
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

const lobby = lobbySound(isMuted);
onMute(lobby.mute);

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
	if (isTouch && navigator.userActivation?.isActive !== false) {
		enterFullscreen().catch(() => {}); // only right after a tap
	}
	$('go').disabled = true;
	$('loading').hidden = false;
	$('status').classList.remove('error');
	let saidQuarter = 0; // for screen readers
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
			configs: isTouch ? undefined : keptConfigs(),
			onStatus: (text) => {
				$('status').textContent = text;
				if (!/\d/.test(text)) {
					$('said').textContent = text; // the megabytes would talk without end
				}
			},
			onProgress: (fraction) => {
				const quarter = Math.floor(fraction * 4) * 25;
				if (quarter > saidQuarter && quarter < 100) {
					saidQuarter = quarter;
					$('said').textContent = `Game files: ${quarter}%`;
				}
				$('bar').style.width = `${Math.round(Math.min(1, fraction) * 100)}%`;
			},
			onLog: (line) => {
				log(line);
				notes?.log(line);
			},
			onLeave,
			onCrash: (reason) => {
				crashed = true;
				showLost('The game crashed', `Reload the page to get back into the match. (${reason})`, { canReload: true });
			},
			...options,
		});
		playing = true;
		lobby.end();
		if ($('share').checked) {
			startNotes(window.etl, name).catch((error) => console.warn('no match report:', error));
		}
		showHorizontally();
		$('deploy').remove();
		keepAspect($('canvas'));
		keepScreenOn();
		if (isTouch) {
			startTouch({
				layer: $('touch'),
				canvas: $('canvas'),
				Module: window.etl,
				run: runCommand,
				aimSpeed: () => 0.7 * aim,
			});
			// after a reload the match starts without a tap: full screen on the first one
			$('touch').addEventListener('pointerup', () => {
				if (!document.fullscreenElement) {
					enterFullscreen().catch(() => {});
				}
			}, { once: true });
		}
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
			if (!gameFiles.needsLicense && !before.left && (hosting ? linkCode : before.code === code && before.joined)) {
				$('enlist').requestSubmit();
			}
		})
		.catch((error) => console.warn('game files:', error)); // checked again on the button
} else {
	$('go').disabled = true;
	showError('This browser can’t play in rooms. Use a current version of Chrome, Edge, Firefox or Safari, on a page with https.');
}
