// What both ends of a room connection share.

/**
 * Bytes waiting for one player. Whatever waits arrives late, so no more than a
 * joining player needs: the description of the match comes in one burst.
 */
const MAX_QUEUED = 32 * 1024;
const GATHER_MS = 3000;

/**
 * Once the browser knows its own addresses, the description holds everything
 * the other side needs: one message each way is enough.
 */
export async function completeDescription(connection) {
	if (connection.iceGatheringState !== 'complete') {
		await new Promise((resolve) => {
			const timer = setTimeout(resolve, GATHER_MS); // a silent STUN server: go with what we have
			connection.addEventListener('icegatheringstatechange', () => {
				if (connection.iceGatheringState === 'complete') {
					clearTimeout(timer);
					resolve();
				}
			});
		});
	}
	return connection.localDescription.sdp;
}

/**
 * Send a game packet, or drop it when the line is full: like UDP, where late
 * packets are useless.
 * @returns {boolean} whether it was sent
 */
export function sendPacket(channel, bytes) {
	if (channel?.readyState === 'open' && channel.bufferedAmount < MAX_QUEUED) {
		channel.send(bytes);
		return true;
	}
	return false;
}

/** Read a JSON message of the "room" channel; null if it isn't one. */
export function parseMessage(data) {
	if (typeof data !== 'string' || data.length > 4096) {
		return null;
	}
	try {
		const message = JSON.parse(data);
		return message && typeof message === 'object' ? message : null;
	} catch {
		return null;
	}
}

export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
