// Battlefield ambience for the website, synthesized with Web Audio (no
// recordings: wind, distant artillery, far-off gunfire and button clicks).
// Off until the visitor switches it on; the choice is remembered.

const STORAGE_KEY = 'etjs.siteSound';
const LEVEL = 0.35;

let ctx = null;
let master = null;
let noise = null;
let timers = [];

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
	pan.connect(master);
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
	source.connect(band).connect(gain).connect(master);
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
		startWind();
		schedule(artillery, 5, 14);
		schedule(gunfire, 7, 20);
	}
	ctx.resume();
	master.gain.setTargetAtTime(LEVEL, ctx.currentTime, 0.6);
	return true;
}

function stop() {
	if (ctx) {
		master.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
		setTimeout(() => ctx?.suspend(), 900);
	}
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
	document.addEventListener('visibilitychange', () => {
		if (!ctx || !on) {
			return;
		}
		if (document.hidden) {
			ctx.suspend();
		} else {
			ctx.resume();
		}
	});
	document.addEventListener('click', (event) => {
		if (on && event.target.closest?.('.btn, .board button, .board a')) {
			click();
		}
	});
	render();
}
