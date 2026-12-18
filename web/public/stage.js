// Where the game is shown. On phones and tablets it is always horizontal:
// Android can lock the screen that way; iPhones can't, so if the phone is held
// upright the whole page is turned by a quarter instead (class "sideways").

const query = (text) => globalThis.matchMedia?.(text).matches ?? false;
/** The main way to point is a finger. ?touch tries it on a computer. */
export const isTouch = Boolean(globalThis.location)
	&& (query('(pointer: coarse)') || new URLSearchParams(location.search).has('touch'));

const root = globalThis.document?.documentElement;
let turning = false;

// Ask the browser how the window is held. Comparing its width and height goes
// wrong on iPhones: after a turn they may still be the old ones for a while.
const portrait = globalThis.matchMedia?.('(orientation: portrait)');
export const isSideways = () => turning && portrait.matches;

/** Width and height there is for the game. */
export function stageSize() {
	return isTouch ? [Math.max(innerWidth, innerHeight), Math.min(innerWidth, innerHeight)] : [innerWidth, innerHeight];
}

/** A place on the screen, as a place on the (maybe turned) page. */
export function toStage(x, y, sideways = isSideways(), width = stageSize()[1]) {
	return sideways ? [y, width - x] : [x, y];
}

let seen = '';
function update() {
	root.classList.toggle('sideways', isSideways());
	root.style.setProperty('--stage-width', `${stageSize()[0]}px`);
	root.style.setProperty('--stage-height', `${stageSize()[1]}px`);
	seen = `${innerWidth} ${innerHeight}`;
}

/** After a turn: look again until the window's new size has surely arrived. */
let watching = 0;
function follow() {
	update();
	clearInterval(watching);
	const end = performance.now() + 2000;
	watching = setInterval(() => {
		if (seen !== `${innerWidth} ${innerHeight}`) {
			dispatchEvent(new Event('resize')); // the game's picture follows too
		} else if (performance.now() > end) {
			clearInterval(watching);
		}
	}, 100);
}

/** From now on the page is a game: horizontal. */
export function showHorizontally() {
	if (isTouch && !turning) {
		turning = true;
		addEventListener('resize', follow);
		portrait.addEventListener('change', follow);
		update();
	}
}

/** Full screen, where the browser has it. Must come from a tap or click. */
export async function enterFullscreen() {
	await root.requestFullscreen({ navigationUI: 'hide' });
	if (isTouch) {
		await screen.orientation?.lock?.('landscape').catch(() => {}); // iPhones and iPads refuse
	}
}

/** The screen stays on while there is a match, also for a host who only watches. */
export function keepScreenOn() {
	const ask = () => {
		if (document.visibilityState === 'visible') {
			navigator.wakeLock?.request('screen').catch(() => {});
		}
	};
	document.addEventListener('visibilitychange', ask); // a hidden tab loses it
	ask();
}
