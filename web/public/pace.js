// Keeps the game as smooth as the screen: when the graphics card can't finish
// its pictures in time, draw fewer pixels, and try more again later. Changing
// this costs nothing (wgl_SetScale), so it may happen during a fight.

const STEP = 0.85;
const WINDOW = 1000; // ms
const LATE = 0.1; // this part of the pictures came late: too slow
const FINE = 0.02;

/**
 * @param {object} options
 * @param {(scale: number) => void} options.setScale part of the width and height to draw
 * @param {() => number} options.busy ms the processor spent on pictures since the start
 * @param {number} [options.least] smallest scale
 * @returns {{frame: (time: number) => void, scale: () => number}} call frame() for every picture
 */
export function createPacer({ setScale, busy, least = 0.5 }) {
	let scale = 1;
	let screen = 1000 / 60; // ms between two pictures when all is well
	let last = 0;
	let start = 0;
	let gaps = [];
	let busyBefore = 0;
	let bad = 0;
	let good = 0;
	let patience = 10; // good seconds before trying more pixels
	let raised = 0; // seconds since that was tried
	let steps = []; // { scale, late } before each step down that hasn't proved useful yet
	let helped = 0; // seconds in a row that were clearly better after a step down
	let rest = 0; // seconds without changes: fewer pixels didn't help
	let wait = 30; // how long that will be next time

	const change = (to) => {
		scale = Math.min(1, Math.max(least, to));
		setScale(scale);
		bad = 0;
		good = 0;
	};

	function second(work) {
		gaps.sort((a, b) => a - b);
		const middle = gaps[gaps.length >> 1];
		screen = Math.max(1000 / 250, Math.min(screen, middle));
		const late = gaps.filter((gap) => gap > screen * 1.4).length / gaps.length;
		raised++;
		if (rest > 0) {
			rest--;
			return;
		}
		// once may be luck
		helped = steps.length && late < steps[0].late * 0.6 ? helped + 1 : 0;
		if (helped === 2) {
			steps = [];
		}
		if (late > LATE && work < screen * 0.55) {
			good = 0;
			if (++bad < 2) {
				return;
			}
			if (raised < 8) {
				patience = Math.min(160, patience * 2); // more was too much
			}
			if (scale <= least && steps.length) {
				// not the graphics card: a saving mode, or a browser that draws less often
				const { scale: first } = steps[0];
				steps = [];
				screen = middle;
				rest = wait;
				wait = Math.min(900, wait * 3);
				change(first);
			} else if (scale > least) {
				steps.push({ scale, late });
				change(scale * STEP);
			}
		} else if (late <= FINE) {
			bad = 0;
			steps = [];
			if (scale < 1 && ++good >= patience) {
				raised = 0;
				change(scale / STEP);
			}
		}
	}

	return {
		scale: () => scale,
		frame(time) {
			const gap = time - last;
			last = time;
			if (!start || gap > 400 || gap <= 0) {
				// the first one, a hidden tab or a map being loaded
				start = time;
				gaps = [];
				busyBefore = busy();
				return;
			}
			gaps.push(gap);
			if (time - start >= WINDOW && gaps.length >= 10) {
				const spent = busy();
				second((spent - busyBefore) / gaps.length);
				busyBefore = spent;
				start = time;
				gaps = [];
			}
		},
	};
}
