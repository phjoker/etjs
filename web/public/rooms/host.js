// The host's side of a room: runs the game server in a worker and connects
// every guest to it.

import { sanitizeName } from '../args.js';
import { HOST_COMMANDS, matchCommands, parseMatch, parsePlayers, playerCommand, refusalFromLog, serverArgs } from './formats.js';
import { isGenuineOffer } from './identity.js';
import { meet } from './meeting.js';
import { connectSocket, HOST_ADDRESS, playerAddress } from './packets.js';
import { completeDescription, parseMessage, randomId, sendPacket } from './peer.js';
import { cleanEntry, createMeter } from './report.js';

const MAX_GUESTS = 24; // a few more than can play, for tabs that were left open
const MAX_ATTEMPTS = 8; // of one guest, at a time
const ATTEMPT_MS = 30_000; // to get through
const MAX_CONNECTING = 48; // of everybody together

/**
 * @param {object} options
 * @param {string} options.code the room's code
 * @param {{relays: string[], iceServers: object[]}} options.network
 * @param {{host: string, map: string, format: string}} options.settings
 * @param {(guests: {name: string}[]) => void} options.onGuests someone came or left
 * @param {(players: {slot: number, address: string, team: string, muted: boolean, name: string, host: boolean}[]) => void} options.onPlayers who is in the game
 * @param {(why: string) => void} options.onRefused the server didn't do what the host just asked
 * @param {(connected: number) => void} options.onRelays how many meeting points work
 * @param {(match: {map: string, format: string}) => void} options.onMatch the players voted for another map or format
 * @param {(message: string) => void} options.onFailed the server stopped
 * @param {(who: string, name: string, entry: object) => void} options.onNote an entry for the match report
 * @param {(line: string) => void} [options.onLog]
 */
export async function openRoom({ code, network, settings, onGuests, onPlayers, onRefused, onRelays, onMatch, onFailed, onNote, onLog = () => {} }) {
	const worker = new Worker(new URL('server-worker.js', import.meta.url), { type: 'module' });
	const session = randomId(); // guests of an earlier one must rejoin
	const guests = new Map(); // by the id of the guest's key
	const removed = new Set(); // ids of guests the host sent away
	let locked = false;
	let connecting = 0;
	let asked = 0; // when the host last wanted something from the server
	let toOwnGame = null;
	let current = settings;
	const meter = createMeter(); // the host's own game

	const server = new Promise((resolve, reject) => {
		worker.onmessage = ({ data }) => {
			if (data.to) {
				if (data.to === playerAddress(0)) {
					meter.received(data.bytes.length);
					toOwnGame?.(HOST_ADDRESS, data.bytes);
				} else {
					sendPacket(byAddress(data.to)?.game, data.bytes);
				}
			} else if (data.log !== undefined) {
				onLog(data.log);
				const why = performance.now() - asked < 1500 && refusalFromLog(data.log);
				if (why) {
					onRefused(why);
				}
			} else if (data.players !== undefined) {
				followVotes(parseMatch(data.players));
				onPlayers(parsePlayers(data.players).map((player) => ({ ...player, host: player.address === playerAddress(0) })));
			} else if (data.stats) {
				const { load, worst, late } = data.stats;
				onLog(`busy ${(100 * load).toFixed(1)}%, longest frame ${worst.toFixed(1)} ms, latest start ${late.toFixed(1)} ms`);
				onNote('server', 'server', {
					time: Date.now(),
					server: { busy: Math.round(1000 * load) / 10, longest: Math.round(10 * worst) / 10, late: Math.round(10 * late) / 10, guests: present().length },
				});
			} else if (data.started) {
				resolve();
			} else if (data.failed) {
				onFailed(data.failed);
				reject(new Error(data.failed));
			}
		};
		worker.onerror = (event) => {
			onFailed(event.message);
			reject(new Error(event.message || 'The game server could not be loaded.'));
		};
	});
	server.catch(() => {}); // reported by connectGame() and onFailed

	const byAddress = (address) => [...guests.values()].find((guest) => guest.address === address);
	const present = () => [...guests.values()].filter((guest) => guest.room?.readyState === 'open');

	function followVotes({ map = current.map, format = current.format }) {
		if (map !== current.map || format !== current.format) {
			current = { ...current, map, format };
			onMatch({ map, format });
			tellGuests();
		}
	}

	let telling = 0;
	/** Several changes at once (or a guest who keeps changing their name) make one message. */
	function tellGuests() {
		telling ||= setTimeout(tellNow, 50);
	}
	function tellNow() {
		telling = 0;
		const names = [current.host, ...present().filter((guest) => guest.name).map((guest) => guest.name)];
		const text = JSON.stringify({ info: { ...current, session, players: names } });
		for (const { room } of present()) {
			room.send(text);
		}
		onGuests(present().map(({ name }) => ({ name })));
	}

	/** The guest got through on this connection: it replaces the one before. */
	function adopt(guest, connection) {
		if (guest.connection !== connection) {
			const previous = guest.connection;
			Object.assign(guest, { connection, game: null, room: null });
			previous?.close();
		}
	}

	/**
	 * Answer an offer. The guest's current connection stays until the new one
	 * really works: only whoever made the offer can complete it, not someone
	 * who copied it from a relay.
	 */
	async function answer(guest, attempt, sdp) {
		const connection = new RTCPeerConnection({ iceServers: network.iceServers });
		connecting++;
		setTimeout(() => {
			connecting--;
			guest.attempts.delete(attempt);
			if (guest.connection !== connection) {
				connection.close();
			}
		}, ATTEMPT_MS);
		connection.ondatachannel = ({ channel }) => {
			if (removed.has(guest.id)) {
				connection.close(); // sent away while this was being set up
				return;
			}
			adopt(guest, connection);
			channel.binaryType = 'arraybuffer';
			if (channel.label === 'game') {
				guest.game = channel;
				try {
					// straight to the server: guests don't wait for this page to draw its own game
					worker.postMessage({ channel, from: guest.address }, [channel]);
					guest.game = null;
				} catch {
					// this browser can't hand channels over: pass the packets along
					channel.onmessage = ({ data }) => {
						if (data instanceof ArrayBuffer) {
							worker.postMessage({ from: guest.address, bytes: new Uint8Array(data) }, [data]);
						}
					};
				}
			} else if (channel.label === 'room') {
				guest.room = channel;
				channel.onopen = tellGuests;
				channel.onclose = () => {
					if (guest.room === channel) {
						tellGuests();
					}
				};
				channel.onmessage = ({ data }) => {
					const message = parseMessage(data);
					const name = typeof message?.name === 'string' ? sanitizeName(message.name) : guest.name;
					if (name !== guest.name) {
						guest.name = name;
						tellGuests();
					}
					const entry = cleanEntry(message?.note);
					if (entry) {
						onNote(guest.id, guest.name, entry);
					}
				};
			}
		};
		connection.onconnectionstatechange = () => {
			// the guest starts over by itself; keep its player address
			if (connection.connectionState === 'failed' && guest.connection === connection) {
				connection.close();
				tellGuests();
			}
		};
		await connection.setRemoteDescription({ type: 'offer', sdp });
		await connection.setLocalDescription(await connection.createAnswer());
		return completeDescription(connection);
	}

	async function onOffer(offer) {
		if (!await isGenuineOffer(offer)) {
			return;
		}
		const { id, attempt, sdp } = offer;
		if (removed.has(id)) {
			await meeting.send({ removed: id, attempt });
			return;
		}
		let guest = guests.get(id);
		if (!guest) {
			if (locked) {
				await meeting.send({ locked: id, attempt });
				return;
			}
			let address = playerAddress(guests.size + 1);
			if (guests.size >= MAX_GUESTS) {
				const gone = [...guests].find(([, { room }]) => room?.readyState !== 'open');
				if (!gone) {
					await meeting.send({ full: id, attempt });
					return;
				}
				guests.delete(gone[0]);
				gone[1].connection?.close();
				address = gone[1].address;
			}
			guest = { id, address, name: '', attempts: new Map() };
			guests.set(id, guest);
		}
		if (!guest.attempts.has(attempt)) {
			if (guest.attempts.size >= MAX_ATTEMPTS || connecting >= MAX_CONNECTING) {
				return;
			}
			guest.attempts.set(attempt, answer(guest, attempt, sdp));
		}
		// the guest repeats its offer until this reaches it
		await meeting.send({ answer: id, attempt, sdp: await guest.attempts.get(attempt) });
	}

	const meeting = await meet({
		code,
		relays: network.relays,
		onRelays,
		onMessage: (message) => {
			if (message.offer) {
				onOffer(message.offer).catch((error) => console.warn('a guest could not be answered:', error));
			}
		},
	});

	return {
		/**
		 * Start the server.
		 * @param {[string, Blob][]} packs the original game packs, by path
		 * @param {Uint8Array} assets etjs_legacy_assets.pk3
		 */
		async startServer(packs, assets) {
			const response = await fetch(new URL('../engine/server/qagame.mp.wasm32.so', import.meta.url), { cache: 'no-cache' });
			if (!response.ok) {
				throw new Error(`The game server could not be loaded (HTTP ${response.status}).`);
			}
			const gameCode = new Uint8Array(await response.arrayBuffer());
			worker.postMessage({
				start: {
					packs: packs.map(([path, data]) => ({ name: path.split('/').pop(), data })),
					files: [['qagame.mp.wasm32.so', gameCode], ['etjs_legacy_assets.pk3', assets]],
					args: serverArgs(current),
				},
			});
			await server;
		},
		/** Connect the host's own game (the `transport` of startETJS). */
		async connectGame(Module) {
			await server;
			const from = playerAddress(0);
			toOwnGame = connectSocket(Module, (to, bytes) => {
				meter.sent(true);
				worker.postMessage({ from, bytes }, [bytes.buffer]);
			});
		},
		/** Packets of the host's own game since the last call, for the match report. */
		network: async () => meter.take(),
		/** Start a match on this map and format. */
		play(match) {
			current = { ...current, ...match };
			for (const command of matchCommands(current)) {
				worker.postMessage({ command });
			}
			tellGuests();
		},
		/** Pause, resume, swap sides and so on, without a vote. */
		command(name) {
			if (Object.hasOwn(HOST_COMMANDS, name)) {
				asked = performance.now();
				worker.postMessage({ command: HOST_COMMANDS[name] });
			}
		},
		/** The host as referee: warn, mute or move a player, or send them away. */
		referee(action, { slot, address }) {
			const command = playerCommand(action, slot);
			if (!command || (action === 'kick' && address === playerAddress(0))) {
				return;
			}
			asked = performance.now();
			worker.postMessage({ command });
			const guest = action === 'kick' && byAddress(address);
			if (guest) {
				removed.add(guest.id);
				guest.name = '';
				if (guest.room?.readyState === 'open') {
					guest.room.send(JSON.stringify({ removed: true }));
				}
				// once the game has said goodbye
				setTimeout(() => {
					guest.connection?.close();
					tellGuests();
				}, 500);
			}
		},
		/** While locked, only players who were in the room before can come (back) in. */
		setLocked(on) {
			locked = on;
		},
		/** Close the room: nothing of it keeps running. */
		close() {
			for (const { room } of present()) {
				room.send(JSON.stringify({ closed: true }));
			}
			meeting.close();
			worker.terminate();
		},
	};
}
