// Around the game, on the play page and in rooms: sound, full screen, mouse
// capture, the invite link and the first visit's license.

import { siteUrl } from '../site.js';
import { enterFullscreen, isTouch, stageSize } from '../stage.js';

const $ = (id) => document.getElementById(id);
if (new URLSearchParams(location.search).has('debug')) {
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
if ($('tip')) {
	const [strong, rest] = TIPS[Math.floor(Math.random() * TIPS.length)];
	const b = document.createElement('b');
	b.textContent = strong;
	$('tip').append('Tip: ', b, rest);
}

/** Copy an invite link, and show it in case the browser refuses. */
export async function copyInvite(link) {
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
}
// close the invite box when going back to the game
$('canvas').addEventListener('mousedown', () => {
	$('invite-box').hidden = true;
});
$('capture').addEventListener('click', () => {
	$('invite-box').hidden = true;
});

// Sound: one button and Alt+M, remembered between visits.
let muteListener = () => {};
/** Tell `listener` when the player switches the sound off or on. */
export const onMute = (listener) => {
	muteListener = listener;
};
let muted = localStorage.getItem('etjs.muted') === '1';
function setMuted(on) {
	muted = on;
	localStorage.setItem('etjs.muted', on ? '1' : '0');
	$('sound').setAttribute('aria-pressed', String(on));
	$('sound').title = `${on ? 'Unmute' : 'Mute'} sound (Alt+M)`;
	$('sound-label').textContent = on ? 'Muted' : 'Sound on';
	window.etl?.etjsSetMuted?.(on);
	muteListener(on);
}
setMuted(muted);
export const isMuted = () => muted;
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
		await enterFullscreen();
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
let captureUnavailable = isTouch || !HTMLCanvasElement.prototype.requestPointerLock;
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
	// the buttons are out of reach while playing, and cover the compass
	document.body.classList.toggle('playing', locked);
});

/**
 * The engine renders at the size chosen when it started. When the window
 * changes, shrink the canvas box to the same aspect ratio (centred) instead of
 * stretching the picture. The box itself is resized, not just the image, so
 * the mouse still lands where the menus are drawn.
 */
export function keepAspect(canvas) {
	const fit = () => {
		if (!canvas.width || !canvas.height) {
			return;
		}
		const scale = Math.min(stageSize()[0] / canvas.width, stageSize()[1] / canvas.height);
		canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
		canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
	};
	addEventListener('resize', fit);
	// the engine may change the backing size (vid_restart)
	new MutationObserver(fit).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
	fit();
}

// The last lines of the engine's console. Shown with ?debug in the address;
// otherwise only kept (etjsLog() in the browser's console), which costs no time.
const logLines = [];
window.etjsLog = () => logLines.join('\n');
export function log(line) {
	logLines.push(line);
	if (logLines.length > 400) {
		logLines.shift();
	}
	if (document.body.classList.contains('debug')) {
		$('log').textContent = logLines.join('\n');
		$('log').scrollTop = $('log').scrollHeight;
	}
}

export function showError(message) {
	$('loading').hidden = false;
	$('status').textContent = message;
	$('status').classList.add('error');
}

/** Show the license of files that will be downloaded, and say so on the main button. */
export async function showLicense(found, buttonText) {
	const response = await fetch(siteUrl('assets/ET-EULA.txt'));
	if (!response.ok) {
		throw new Error(`License text unavailable (HTTP ${response.status})`);
	}
	$('license').textContent = await response.text();
	$('supplies-size').textContent = String(Math.round(found.total / 1e6));
	$('supplies-source').textContent = new URL(found.files[0].url).host;
	$('supplies-unstored').hidden = found.canStore;
	$('supplies').hidden = false;
	$('go').textContent = buttonText;
}
