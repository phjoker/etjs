// The game server of a room, in a worker of the player who hosts it. Workers
// keep running at full speed when their tab is in the background.

import createETLServer from '../engine/server/etlded.js';
import { connectSocket } from './packets.js';
import { sendPacket } from './peer.js';

const TICK_MS = 4;
let receive = null;
let command = null;
const channels = new Map(); // player address -> WebRTC channel, where the browser can hand them to a worker

async function start({ packs, files, args }) {
	const log = (line) => postMessage({ log: line });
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
	Module.callMain(args);
	let busy = 0;
	let worst = 0;
	let last = performance.now();
	setInterval(() => {
		const before = performance.now();
		Module._Sys_EmscriptenServerFrame();
		const spent = performance.now() - before;
		busy += spent;
		worst = Math.max(worst, spent, 0);
		if (before - last > 5000) {
			postMessage({ stats: { load: busy / (before - last), worst } });
			busy = 0;
			worst = 0;
			last = before;
		}
	}, TICK_MS);
	postMessage({ started: true });
}

addEventListener('message', ({ data }) => {
	if (data.channel) {
		const { channel, from } = data;
		channel.binaryType = 'arraybuffer';
		channel.onmessage = ({ data: packet }) => {
			if (packet instanceof ArrayBuffer) {
				receive?.(from, new Uint8Array(packet));
			}
		};
		channels.set(from, channel);
	} else if (data.from) {
		receive?.(data.from, data.bytes);
	} else if (data.command) {
		command?.(data.command);
	} else if (data.start) {
		start(data.start).catch((error) => postMessage({ failed: String(error?.message ?? error) }));
	}
});
