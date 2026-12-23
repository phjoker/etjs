// A guest's side of a room: finds the host, connects straight to their
// browser and stays connected.

import { meet } from './meeting.js';
import { connectSocket, HOST_ADDRESS } from './packets.js';
import { completeDescription, parseMessage, randomId, sendPacket } from './peer.js';
import { createMeter, describeRoute } from './report.js';

const ASK_AGAIN_MS = 3000;
const CONNECT_MS = 15_000;
const LOST_MS = 6000;

/**
 * States: "searching" (no word from the host yet), "connecting", "connected",
 * "locked" (nobody new may come in), "removed" (by the host, for good),
 * "blocked" (the host answered, but no direct connection works; still
 * trying), "full", "closed" (the host left; still looking, in case it was a
 * reload).
 * @param {object} options
 * @param {string} options.code the room's code
 * @param {{relays: string[], iceServers: object[]}} options.network
 * @param {object} options.identity from createIdentity(); the same one after a reload keeps the player's place
 * @param {(state: string) => void} options.onState
 * @param {(info: {host: string, map: string, format: string, players: string[], session: string}) => void} options.onInfo
 */
export async function joinRoom({ code, network, identity, onState, onInfo }) {
	const { id } = identity;
	let connection = null;
	let game = null;
	let room = null;
	let attempt = '';
	let timers = [];
	let state = '';
	let failures = 0;
	let name = '';
	let ended = false;
	let hostLeft = false;
	let toGame = null;
	const meter = createMeter();
	const notes = []; // for the host's match report, until they are sent
	let reached;
	const hostReached = new Promise((resolve) => {
		reached = resolve;
	});

	const setState = (next) => {
		if (state !== next) {
			state = next;
			onState(next);
		}
	};
	const stopTimers = () => {
		timers.forEach(clearTimeout);
		timers.forEach(clearInterval);
		timers = [];
	};

	async function connect() {
		if (ended) {
			return;
		}
		stopTimers();
		connection?.close();
		const mine = new RTCPeerConnection({ iceServers: network.iceServers });
		connection = mine;
		attempt = randomId();
		game = mine.createDataChannel('game', { ordered: false, maxRetransmits: 0 });
		game.binaryType = 'arraybuffer';
		game.onmessage = ({ data }) => {
			if (data instanceof ArrayBuffer) {
				meter.received(data.byteLength);
				toGame?.(HOST_ADDRESS, new Uint8Array(data));
			}
		};
		room = mine.createDataChannel('room');
		room.onopen = () => {
			stopTimers();
			failures = 0;
			hostLeft = false;
			setState('connected');
			reached();
			sendName();
			sendNotes();
		};
		room.onclose = () => lost(mine);
		room.onmessage = ({ data }) => {
			const message = parseMessage(data);
			if (message?.removed) {
				sentAway();
			} else if (message?.info) {
				onInfo(message.info);
			} else if (message?.closed) {
				hostLeft = true; // for good, or just reloading: keep looking
				lost(mine);
			}
		};
		let lostTimer = 0;
		mine.onconnectionstatechange = () => {
			clearTimeout(lostTimer);
			if (mine.connectionState === 'failed') {
				lost(mine);
			} else if (mine.connectionState === 'disconnected') {
				// often comes back by itself
				lostTimer = setTimeout(lost, LOST_MS, mine);
			}
		};
		await mine.setLocalDescription(await mine.createOffer());
		const sdp = await completeDescription(mine);
		if (connection !== mine || ended) {
			return;
		}
		const offer = await identity.signOffer(attempt, sdp);
		if (connection !== mine || ended) {
			return;
		}
		const ask = () => meeting.send({ offer });
		timers.push(setInterval(ask, ASK_AGAIN_MS));
		ask();
	}

	function lost(which) {
		if (which !== connection || ended) {
			return;
		}
		failures += which.remoteDescription && state !== 'connected' ? 1 : 0;
		setState(hostLeft ? 'closed' : failures >= 2 ? 'blocked' : 'searching');
		connect();
	}

	function sentAway() {
		setState('removed');
		close();
	}

	async function onAnswer({ attempt: answered, sdp }) {
		if (answered !== attempt || typeof sdp !== 'string' || connection.signalingState !== 'have-local-offer') {
			return;
		}
		stopTimers();
		if (state !== 'blocked') {
			setState('connecting');
		}
		const mine = connection;
		timers.push(setTimeout(lost, CONNECT_MS, mine));
		await mine.setRemoteDescription({ type: 'answer', sdp });
	}

	/** No name yet: not in the match (or back from it). */
	function sendName() {
		if (room?.readyState === 'open') {
			room.send(JSON.stringify({ name }));
		}
	}

	function sendNotes() {
		while (notes.length && room?.readyState === 'open') {
			room.send(notes.shift());
		}
	}

	function close() {
		ended = true;
		stopTimers();
		connection?.close();
		meeting.close();
	}

	const meeting = await meet({
		code,
		relays: network.relays,
		onMessage: (message) => {
			if (message.answer === id) {
				onAnswer(message).catch((error) => console.warn('bad answer from the host:', error));
			} else if (message.attempt === attempt && state !== 'connected') {
				if (message.full === id) {
					setState('full');
				} else if (message.locked === id) {
					setState('locked');
				} else if (message.removed === id) {
					sentAway();
				}
			}
		},
		// first relay reached: don't wait for the next repeat
		onRelays: (connected) => {
			if (connected === 1 && state === 'searching') {
				connect();
			}
		},
	});
	setState('searching');

	return {
		/** Tell the room who is playing. */
		setName(value) {
			name = value;
			sendName();
		},
		/** Time to the host and back in ms, or null when not known yet. */
		async ping() {
			const times = [];
			for (const report of (await connection?.getStats())?.values() ?? []) {
				if (report.type === 'candidate-pair' && report.nominated && report.currentRoundTripTime !== undefined) {
					times.push(report.currentRoundTripTime * 1000);
				}
			}
			return times.length ? Math.round(Math.min(...times)) : null;
		},
		/** Connect the game once there is a connection (the `transport` of startETJS). */
		async connectGame(Module) {
			await hostReached;
			toGame = connectSocket(Module, (to, bytes) => meter.sent(sendPacket(game, bytes)));
		},
		/** Packets and route since the last call, for the match report. */
		network: async () => ({ ...meter.take(), ...await describeRoute(connection) }),
		/** Give the host an entry of the match report. */
		note(entry) {
			const text = JSON.stringify({ note: entry });
			if (text.length <= 4096) {
				notes.push(text);
				notes.splice(0, notes.length - 500);
				sendNotes();
			}
		},
		close,
	};
}
