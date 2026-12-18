// The website's sound. With the game installed in this browser: the theme of its
// main menu, read from the player's own copy (it is id Software's, so the site
// itself can't have it). Without: a piece of our own. Behind both, a far-off
// battlefield. Everything but the theme is synthesized.
// Off until the visitor switches it on; the choice is remembered.

import { storedPack } from '../game-files.js';
import { readFromPack } from '../pack.js';
import { isTouch } from '../stage.js';

const STORAGE_KEY = 'etjs.siteSound';
const LEVEL = 0.35;

let ctx = null;
let master = null;
let field = null; // wind, shells and gunfire: quiet behind the music
let noise = null;
let timers = [];
let audible = false;
let sleep = 0;

function noiseBuffer(context) {
	const length = context.sampleRate * 2;
	const buffer = context.createBuffer(1, length, context.sampleRate);
	const data = buffer.getChannelData(0);
	for (let i = 0; i < length; i++) {
		data[i] = Math.random() * 2 - 1;
	}
	return buffer;
}

function noiseSource() {
	const source = ctx.createBufferSource();
	source.buffer = noise;
	source.loop = true;
	source.playbackRate.value = 0.8 + Math.random() * 0.4;
	return source;
}

function panner(value) {
	const pan = ctx.createStereoPanner();
	pan.pan.value = value;
	pan.connect(field);
	return pan;
}

/** Wind: band-passed noise that slowly swells and fades. */
function startWind() {
	const source = noiseSource();
	const band = ctx.createBiquadFilter();
	band.type = 'bandpass';
	band.frequency.value = 420;
	band.Q.value = 0.6;
	const gain = ctx.createGain();
	gain.gain.value = 0.16;
	const lfo = ctx.createOscillator();
	lfo.frequency.value = 0.07;
	const lfoDepth = ctx.createGain();
	lfoDepth.gain.value = 180;
	lfo.connect(lfoDepth).connect(band.frequency);
	const swell = ctx.createOscillator();
	swell.frequency.value = 0.045;
	const swellDepth = ctx.createGain();
	swellDepth.gain.value = 0.08;
	swell.connect(swellDepth).connect(gain.gain);
	source.connect(band).connect(gain).connect(field);
	source.start();
	lfo.start();
	swell.start();
}

/** A distant shell: a low thump and a long rumbling tail. */
function artillery() {
	const t = ctx.currentTime + 0.05;
	const out = panner(Math.random() * 1.6 - 0.8);
	const distance = 0.35 + Math.random() * 0.65;

	const rumble = noiseSource();
	const low = ctx.createBiquadFilter();
	low.type = 'lowpass';
	low.frequency.setValueAtTime(260 * distance + 60, t);
	low.frequency.exponentialRampToValueAtTime(70, t + 2.5);
	const rumbleGain = ctx.createGain();
	rumbleGain.gain.setValueAtTime(0.0001, t);
	rumbleGain.gain.exponentialRampToValueAtTime(0.9 * distance, t + 0.03);
	rumbleGain.gain.exponentialRampToValueAtTime(0.0001, t + 1.6 + 2 * distance);
	rumble.connect(low).connect(rumbleGain).connect(out);
	rumble.start(t);
	rumble.stop(t + 4.5);

	const thump = ctx.createOscillator();
	thump.type = 'sine';
	thump.frequency.setValueAtTime(70, t);
	thump.frequency.exponentialRampToValueAtTime(32, t + 0.5);
	const thumpGain = ctx.createGain();
	thumpGain.gain.setValueAtTime(0.0001, t);
	thumpGain.gain.exponentialRampToValueAtTime(0.7 * distance, t + 0.02);
	thumpGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
	thump.connect(thumpGain).connect(out);
	thump.start(t);
	thump.stop(t + 1);
}

/** Far-off automatic fire: a short burst of muffled cracks. */
function gunfire() {
	const out = panner(Math.random() * 1.8 - 0.9);
	const rounds = 4 + Math.floor(Math.random() * 9);
	const interval = 0.085 + Math.random() * 0.04;
	const level = 0.12 + Math.random() * 0.12;
	let t = ctx.currentTime + 0.05;
	for (let i = 0; i < rounds; i++) {
		const crack = noiseSource();
		const band = ctx.createBiquadFilter();
		band.type = 'bandpass';
		band.frequency.value = 700 + Math.random() * 300;
		band.Q.value = 1.2;
		const gain = ctx.createGain();
		gain.gain.setValueAtTime(0.0001, t);
		gain.gain.exponentialRampToValueAtTime(level, t + 0.004);
		gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
		crack.connect(band).connect(gain).connect(out);
		crack.start(t);
		crack.stop(t + 0.15);
		t += interval * (0.9 + Math.random() * 0.2);
	}
}

/** The theme of the game's main menu, from this browser's copy of the game. */
async function playTheme(context) {
	const pack = await storedPack('etmain/pak0.pk3');
	const file = pack && await readFromPack(pack, 'sound/music/menu_server.wav');
	if (!file) {
		return false;
	}
	const source = context.createBufferSource();
	source.buffer = await context.decodeAudioData(file);
	source.loop = true;
	const gain = context.createGain();
	gain.gain.value = 1.5;
	source.connect(gain).connect(master);
	source.start();
	return true;
}

// our own piece: slow low strings in D minor, a kettledrum and a distant horn
const BAR = 7;
const PIECE = [
	{ chord: [73.42, 110, 146.83, 174.61], horn: [293.66, 349.23] },
	{ chord: [58.27, 116.54, 146.83, 174.61], horn: [329.63, 293.66] },
	{ chord: [49, 98, 146.83, 233.08], horn: [] },
	{ chord: [55, 110, 138.59, 164.81], horn: [277.18, 220] },
];
let bar = 0;

function voice(frequency, type, at, length, level, cutoff) {
	const filter = ctx.createBiquadFilter();
	filter.type = 'lowpass';
	filter.frequency.value = cutoff;
	const gain = ctx.createGain();
	gain.gain.setValueAtTime(0, at);
	gain.gain.linearRampToValueAtTime(level, at + length * 0.35);
	gain.gain.linearRampToValueAtTime(0, at + length);
	filter.connect(gain).connect(master);
	for (const detune of [-7, 6]) {
		const tone = ctx.createOscillator();
		tone.type = type;
		tone.frequency.value = frequency;
		tone.detune.value = detune;
		tone.connect(filter);
		tone.start(at);
		tone.stop(at + length);
	}
}

function kettledrum(at, level) {
	const tone = ctx.createOscillator();
	tone.frequency.setValueAtTime(84, at);
	tone.frequency.exponentialRampToValueAtTime(73.42, at + 0.15);
	const gain = ctx.createGain();
	gain.gain.setValueAtTime(level, at);
	gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.8);
	tone.connect(gain).connect(master);
	tone.start(at);
	tone.stop(at + 1.9);
}

function playPiece() {
	if (ctx?.state === 'running') {
		const t = ctx.currentTime + 0.1;
		const { chord, horn } = PIECE[bar++ % PIECE.length];
		chord.forEach((frequency) => voice(frequency, 'sawtooth', t, BAR + 2.5, 0.075, 420));
		horn.forEach((frequency, i) => voice(frequency, 'triangle', t + 1 + i * 2.6, 3.4, 0.05, 900));
		[0, 0.22, 3.5].forEach((beat, i) => kettledrum(t + beat, [0.5, 0.22, 0.34][i]));
	}
	timers.push(setTimeout(playPiece, BAR * 1000));
}

async function startMusic() {
	const context = ctx;
	const theme = await playTheme(context).catch((error) => {
		console.debug('no menu theme:', error?.message ?? error);
		return false;
	});
	if (!theme && ctx === context) {
		playPiece();
	}
}

/** Button click: a dry metallic tick, like a radio switch. */
function click() {
	if (!ctx || ctx.state !== 'running') {
		return;
	}
	const t = ctx.currentTime;
	for (const [offset, freq] of [[0, 2600], [0.028, 1800]]) {
		const tick = noiseSource();
		const high = ctx.createBiquadFilter();
		high.type = 'bandpass';
		high.frequency.value = freq;
		high.Q.value = 3;
		const gain = ctx.createGain();
		gain.gain.setValueAtTime(0.0001, t + offset);
		gain.gain.exponentialRampToValueAtTime(0.5, t + offset + 0.002);
		gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.035);
		tick.connect(high).connect(gain).connect(master);
		tick.start(t + offset);
		tick.stop(t + offset + 0.05);
	}
}

function schedule(fn, min, max) {
	const run = () => {
		if (ctx?.state === 'running') {
			fn();
		}
		timers.push(setTimeout(run, (min + Math.random() * (max - min)) * 1000));
	};
	timers.push(setTimeout(run, (min / 2 + Math.random() * min) * 1000));
}

function start() {
	if (!ctx) {
		const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
		if (!Context) {
			return false;
		}
		ctx = new Context();
		noise = noiseBuffer(ctx);
		master = ctx.createGain();
		master.gain.value = 0;
		master.connect(ctx.destination);
		field = ctx.createGain();
		field.gain.value = 0.4;
		field.connect(master);
		startWind();
		schedule(artillery, 5, 14);
		schedule(gunfire, 7, 20);
		startMusic();
	}
	audible = true;
	clearTimeout(sleep);
	ctx.resume();
	master.gain.setTargetAtTime(LEVEL, ctx.currentTime, 0.6);
	return true;
}

function stop() {
	audible = false;
	if (ctx) {
		master.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
		clearTimeout(sleep);
		sleep = setTimeout(() => ctx?.suspend(), 900);
	}
}

// no sound from a tab nobody looks at
document.addEventListener('visibilitychange', () => {
	if (ctx && audible) {
		document.hidden ? ctx.suspend() : ctx.resume();
	}
});

/** Where the player waits for a match: the same sound, if they switched it on. */
export function lobbySound(isMuted) {
	const begin = () => {
		if (!isMuted()) {
			start();
		}
	};
	if (!isTouch && localStorage.getItem(STORAGE_KEY) === '1') { // phones need the memory for the game
		addEventListener('pointerdown', begin, { once: true, capture: true });
		addEventListener('keydown', begin, { once: true, capture: true });
	}
	return {
		mute: (on) => ctx && (on ? stop() : start()),
		/** The match begins: nothing of this may run next to the game. */
		end() {
			removeEventListener('pointerdown', begin, { capture: true });
			removeEventListener('keydown', begin, { capture: true });
			audible = false;
			clearTimeout(sleep);
			timers.forEach(clearTimeout);
			timers = [];
			ctx?.close();
			ctx = null;
		},
	};
}

/** Wire a toggle button (aria-pressed) and click sounds on .btn elements. */
export function setupAmbience(button) {
	let on = false;
	const label = button.querySelector('[data-label]');
	const render = () => {
		button.setAttribute('aria-pressed', String(on));
		button.title = on ? 'Turn site sound off' : 'Turn site sound on';
		if (label) {
			label.textContent = on ? 'Sound on' : 'Sound off';
		}
	};
	button.addEventListener('click', () => {
		on = !on;
		localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
		if (on) {
			on = start();
		} else {
			stop();
		}
		render();
	});
	// browsers only allow audio after a gesture: resume a remembered "on" at the first one
	if (localStorage.getItem(STORAGE_KEY) === '1') {
		const resume = () => {
			on = start();
			render();
		};
		addEventListener('pointerdown', resume, { once: true, capture: true });
		addEventListener('keydown', resume, { once: true, capture: true });
	}
	document.addEventListener('click', (event) => {
		if (on && event.target.closest?.('.btn, .picker button')) {
			click();
		}
	});
	render();
}
