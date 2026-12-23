// The game server of a room, in a worker of the player who hosts it. Workers
// keep running at full speed when their tab is in the background.

import createETLServer from '../engine/server/etlded.js';
import { createLimiter } from './limits.js';
import { connectSocket } from './packets.js';
import { sendPacket } from './peer.js';

let receive = null;
let command = null;
let wake = () => {};
const limits = new Map(); // player address -> whether their next packet may pass
const channels = new Map(); // player address -> WebRTC channel, where the browser can hand them to a worker

/**
 * Read the packs in large pieces. The engine asks for a few hundred bytes at a
 * time, and every read of a Blob is slow: scanning the packs took 7 seconds.
 */
function readAhead({ stream_ops: ops }) {
	const PIECE = 1 << 20;
	const pieces = new Map(); // "file:piece" -> bytes, oldest first
	const reader = new FileReaderSync();
	ops.read = ({ node }, buffer, offset, length, position) => {
		const end = Math.min(position + length, node.size);
		for (let at = position; at < end;) {
			const index = Math.floor(at / PIECE);
			const key = `${node.id}:${index}`;
			let piece = pieces.get(key);
			if (!piece) {
				piece = new Uint8Array(reader.readAsArrayBuffer(node.contents.slice(index * PIECE, (index + 1) * PIECE)));
				pieces.set(key, piece);
				if (pieces.size > 16) {
					pieces.delete(pieces.keys().next().value);
				}
			}
			const part = piece.subarray(at - index * PIECE, end - index * PIECE);
			buffer.set(part, offset + at - position);
			at += part.length;
		}
		return Math.max(0, end - position);
	};
}

/** A packet from a player: heard at once, unless they send far too many. */
function hear(from, bytes) {
	let mayPass = limits.get(from);
	if (!mayPass) {
		limits.set(from, mayPass = createLimiter());
	}
	if (receive && mayPass()) {
		receive(from, bytes);
		wake();
	}
}

async function start({ packs, files, args }) {
	let lastError = '';
	const log = (line) => {
		const text = line.replace(/\x1b\[[\d;]*m|\^./g, '').trim().replace(/^\d+\s+/, '');
		if (/^(Sys_)?ERROR\b/i.test(text)) {
			lastError = text.slice(0, 200);
		}
		postMessage({ log: line });
	};
	const Module = await createETLServer({
		print: log,
		printErr: log,
		stdin: () => null,
		locateFile: (file) => new URL(`../engine/server/${file}`, import.meta.url).href,
	});
	const { FS } = Module;
	FS.mkdir('/etl');
	FS.mkdir('/etl/legacy');
	// the game packs stay on disk: the server only reads the map and its scripts
	FS.mkdir('/etl/etmain');
	readAhead(Module.WORKERFS);
	FS.mount(Module.WORKERFS, { blobs: packs }, '/etl/etmain');
	for (const [name, bytes] of files) {
		const folder = `/etl/legacy/${name}`.split('/').slice(0, -1).join('/');
		FS.createPath('/', folder, true, true);
		FS.writeFile(`/etl/legacy/${name}`, bytes);
	}
	receive = connectSocket(Module, (to, bytes) => {
		if (channels.has(to)) {
			sendPacket(channels.get(to), bytes);
		} else {
			postMessage({ to, bytes }, [bytes.buffer]);
		}
	});
	command = (text) => {
		const pointer = Module.stringToNewUTF8(text);
		Module._Sys_EmscriptenServerCommand(pointer);
		Module._free(pointer);
	};
	let timer = 0;
	let stopped = false;
	/** The match can't go on: tell the page instead of leaving everybody in a dead room. */
	const fail = (reason) => {
		stopped = true;
		receive = command = null;
		wake = () => {};
		clearTimeout(timer);
		clearInterval(watch);
		postMessage({ failed: lastError || reason });
	};
	let known = '';
	const watch = setInterval(() => {
		const players = Module.UTF8ToString(Module._Sys_EmscriptenServerPlayers());
		if (players !== known) {
			known = players;
			postMessage({ players });
		}
	}, 1000);
	Module.callMain(args);
	// the first pass loads the map; only then can anyone connect
	if (Module._Sys_EmscriptenServerFrame() < 0) {
		fail('The match could not be started.');
		return;
	}
	let busy = 0;
	let worst = 0;
	let late = 0;
	let last = performance.now();
	let due = last;
	let woken = false;
	const frame = () => {
		if (stopped) {
			return;
		}
		const before = performance.now();
		late = Math.max(late, before - due);
		woken = false;
		clearTimeout(timer);
		let wait;
		try {
			wait = Module._Sys_EmscriptenServerFrame();
		} catch (error) {
			fail(String(error?.message ?? error));
			return;
		}
		if (wait < 0) {
			fail('The match ended.');
			return;
		}
		// wait exactly until the next game frame: updates leave evenly
		const after = performance.now();
		timer = setTimeout(frame, wait);
		due = after + wait;
		busy += after - before;
		worst = Math.max(worst, after - before);
		if (before - last > 5000) {
			postMessage({ stats: { load: busy / (before - last), worst, late } });
			busy = 0;
			worst = 0;
			late = 0;
			last = before;
		}
	};
	// what a player did counts at once, not in the next game frame
	wake = () => {
		if (!woken) {
			woken = true;
			setTimeout(frame, 0);
		}
	};
	frame();
	postMessage({ started: true });
}

addEventListener('message', ({ data }) => {
	if (data.channel) {
		const { channel, from } = data;
		channel.binaryType = 'arraybuffer';
		channel.onmessage = ({ data: packet }) => {
			if (packet instanceof ArrayBuffer) {
				hear(from, new Uint8Array(packet));
			}
		};
		channels.set(from, channel);
	} else if (data.from) {
		hear(data.from, data.bytes);
	} else if (data.command) {
		command?.(data.command);
		wake();
	} else if (data.start) {
		start(data.start).catch((error) => postMessage({ failed: String(error?.message ?? error) }));
	}
});
