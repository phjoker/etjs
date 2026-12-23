// A game sends up to 125 packets a second. Far more than that is not a player,
// and must not take the game server's time from the others.
const PER_SECOND = 600;
const BURST = 600; // what waited during a hiccup of the line comes at once

/**
 * @param {() => number} [now] ms
 * @returns {() => boolean} whether the next packet may pass
 */
export function createLimiter(now = () => performance.now()) {
	let left = BURST;
	let last = now();
	return () => {
		const time = now();
		left = Math.min(BURST, left + (time - last) * PER_SECOND / 1000);
		last = time;
		if (left < 1) {
			return false;
		}
		left--;
		return true;
	};
}
