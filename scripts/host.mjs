#!/usr/bin/env node
// etjs host: run an ET: Legacy server on this computer and invite friends.
//
//   npm run host                      Oasis, private (password), 12 players
//   npm run host -- --map radar --players 16 --name "Friday frag"
//   npm run host -- --open            no password
//   npm run host -- --public          also list it in the public server list
//   npm run host -- --relay https://etjs.example   friends anywhere can join
//
// Starts the official ET: Legacy 2.86.2 dedicated server (etlded) on this
// machine and prints an invite link.
//
// Without --relay: the etjs web server runs here too, and friends on the same
// network (Wi-Fi / LAN) join through it. Its gateway only relays to this
// one server.
//
// With --relay (or ETJS_RELAY): an outgoing connection to the etjs relay gives
// the game a public address there. Browser players open the relay's invite
// link; desktop ET: Legacy 2.86.2 players /connect to the same address. No
// port forwarding.
//
// Environment:
//   ETJS_SERVER_DIR  official ET: Legacy 2.86.2 folder with etlded
//                    (default .cache/etlegacy-v2.86.2/extracted/etlegacy-v2.86.2-macOS)
//   ETJS_DATA_DIR    folder with etmain/pak0.pk3 (default /Applications/ETLegacy)

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startRelayAgent } from './relay-agent.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.resolve(process.env.ETJS_SERVER_DIR ?? path.join(ROOT, '.cache/etlegacy-v2.86.2/extracted/etlegacy-v2.86.2-macOS'));
const DATA_DIR = path.resolve(process.env.ETJS_DATA_DIR ?? '/Applications/ETLegacy');
const STATE_DIR = path.join(ROOT, '.cache/host');

const { values: opts } = parseArgs({
	options: {
		map: { type: 'string', default: 'oasis' },
		name: { type: 'string', default: `${os.userInfo().username}'s game` },
		players: { type: 'string', default: '12' },
		port: { type: 'string', default: '27960' },
		'web-port': { type: 'string', default: '8080' },
		open: { type: 'boolean', default: false },
		public: { type: 'boolean', default: false },
		relay: { type: 'string', default: process.env.ETJS_RELAY ?? '' },
		help: { type: 'boolean', short: 'h', default: false },
	},
});

if (opts.help) {
	console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 26).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
	process.exit(0);
}

function fail(message) {
	console.error(`etjs host: ${message}`);
	process.exit(1);
}

// --- check inputs: they end up on the server's command line
const map = opts.map;
if (!/^[A-Za-z0-9_-]{1,40}$/.test(map)) {
	fail('--map takes a map name such as oasis, radar, goldrush');
}
const hostname = opts.name.replace(/["\\;\u0000-\u001f]/g, '').slice(0, 40).trim() || 'etjs game';
const players = Number(opts.players);
const gamePort = Number(opts.port);
const webPort = Number(opts['web-port']);
if (!Number.isInteger(players) || players < 2 || players > 64) {
	fail('--players must be 2-64');
}
for (const [name, value] of [['--port', gamePort], ['--web-port', webPort]]) {
	if (!Number.isInteger(value) || value < 1024 || value > 65535) {
		fail(`${name} must be 1024-65535`);
	}
}

let relayUrl = null;
if (opts.relay) {
	try {
		relayUrl = new URL(opts.relay);
	} catch {
		relayUrl = null;
	}
	if (!relayUrl || !/^https?:$/.test(relayUrl.protocol)) {
		fail('--relay takes the relay site address, such as https://etjs.example');
	}
}
const relayBase = relayUrl ? relayUrl.origin : '';

const etlded = path.join(SERVER_DIR, 'etlded');
if (!fs.existsSync(etlded) || !fs.existsSync(path.join(SERVER_DIR, 'legacy/legacy_v2.86.2.pk3'))) {
	fail(`ET: Legacy 2.86.2 server not found in ${SERVER_DIR}.\nDownload the official release from https://www.etlegacy.com/download and set ETJS_SERVER_DIR.`);
}
if (!fs.existsSync(path.join(DATA_DIR, 'etmain/pak0.pk3'))) {
	fail(`game data (etmain/pak0.pk3) not found in ${DATA_DIR}; set ETJS_DATA_DIR`);
}

// --- base folder: the official server files plus the original game paks,
// linked rather than copied
const base = path.join(STATE_DIR, 'base');
const home = path.join(STATE_DIR, 'home');
fs.rmSync(base, { recursive: true, force: true });
fs.mkdirSync(path.join(base, 'etmain'), { recursive: true });
fs.mkdirSync(home, { recursive: true });
for (const entry of fs.readdirSync(path.join(SERVER_DIR, 'etmain'))) {
	fs.symlinkSync(path.join(SERVER_DIR, 'etmain', entry), path.join(base, 'etmain', entry));
}
for (const pak of ['pak0.pk3', 'pak1.pk3', 'pak2.pk3']) {
	fs.symlinkSync(path.join(DATA_DIR, 'etmain', pak), path.join(base, 'etmain', pak));
}
fs.symlinkSync(path.join(SERVER_DIR, 'legacy'), path.join(base, 'legacy'));

// --- this machine's address on the local network
function lanAddress() {
	for (const list of Object.values(os.networkInterfaces())) {
		for (const net of list ?? []) {
			if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
				return net.address;
			}
		}
	}
	return '127.0.0.1';
}
const lan = lanAddress();
const serverAddr = `${lan}:${gamePort}`;
const webBase = `http://${lan}:${webPort}`;
const password = opts.open ? '' : crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
const rconPassword = crypto.randomBytes(12).toString('base64url');

// --- the game server
const serverArgs = [
	'+set', 'fs_basepath', base,
	'+set', 'fs_homepath', home,
	'+set', 'fs_game', 'legacy',
	'+set', 'net_port', String(gamePort),
	// behind the relay, the relay announces the game to the master instead
	'+set', 'dedicated', opts.public && !relayUrl ? '2' : '1',
	'+exec', 'etl_server.cfg',
	'+set', 'sv_hostname', hostname,
	'+set', 'sv_maxclients', String(players),
	'+set', 'g_password', password,
	'+set', 'rconpassword', rconPassword,
	'+set', 'sv_pure', '1',
	// relayed players all come from 127.0.0.1
	'+set', 'sv_ipMaxClients', '0',
	'+set', 'sv_allowDownload', '1',
	'+set', 'sv_dlRate', '10000',
	// fast download from this machine's web server
	'+set', 'sv_wwwDownload', '1',
	'+set', 'sv_wwwBaseURL', relayUrl ? `${relayBase}/official` : `${webBase}/hosted`,
	'+set', 'g_gametype', '2',
	'+map', map,
];
if (!opts.public || relayUrl) {
	for (let i = 1; i <= 5; i++) {
		serverArgs.splice(serverArgs.indexOf('+exec'), 0, '+set', `sv_master${i}`, '');
	}
}

const children = [];
function start(command, args, env, label) {
	const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
	children.push(child);
	const out = fs.createWriteStream(path.join(STATE_DIR, `${label}.log`));
	child.stdout.pipe(out);
	child.stderr.pipe(out);
	child.on('exit', (code, signal) => {
		if (!stopping) {
			console.error(`etjs host: ${label} stopped (${signal ?? code}); see .cache/host/${label}.log`);
			stop(1);
		}
	});
	return child;
}

let stopping = false;
function stop(code = 0) {
	stopping = true;
	for (const child of children) {
		child.kill('SIGTERM');
	}
	setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

fs.mkdirSync(STATE_DIR, { recursive: true });
start(etlded, serverArgs, {}, 'server');
if (!relayUrl) start(process.execPath, [path.join(ROOT, 'gateway/src/server.mjs')], {
	ETJS_HOST: '0.0.0.0',
	ETJS_PORT: String(webPort),
	ETJS_DATA_DIR: DATA_DIR,
	// relay only to this server, nothing else on the network
	ETJS_ALLOW_PRIVATE: '0',
	ETJS_HOSTED_SERVERS: serverAddr,
	ETJS_HOSTED_DIR: base,
	ETJS_HOSTED_URL: `${webBase}/hosted`,
}, 'web');

// --- wait until the server answers, then print the invite
async function serverReady(timeoutMs = 30_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const ok = await new Promise((resolve) => {
			const sock = dgram.createSocket('udp4');
			const timer = setTimeout(() => {
				sock.close();
				resolve(false);
			}, 700);
			sock.once('message', () => {
				clearTimeout(timer);
				sock.close();
				resolve(true);
			});
			sock.send(Buffer.concat([Buffer.from([255, 255, 255, 255]), Buffer.from('getinfo etjs')]), gamePort, lan);
		});
		if (ok) {
			return true;
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	return false;
}

if (!(await serverReady())) {
	console.error('etjs host: the game server did not answer; see .cache/host/server.log');
	stop(1);
} else if (relayUrl) {
	const agent = startRelayAgent({ relayUrl: relayBase, serverPort: gamePort, listed: opts.public });
	children.push({ kill: () => agent.stop() });
	let shown = false;
	agent.on('room', ({ addr }) => {
		if (shown) {
			console.log(`etjs host: reconnected to the relay (${addr})`);
			return;
		}
		shown = true;
		const invite = `${relayBase}/play/?connect=${encodeURIComponent(addr)}${password ? `&password=${password}` : ''}`;
		console.log(`
  ${hostname} is up on ${map}  (${players} players${password ? ', private' : ', open'}${opts.public ? ', listed publicly' : ''})

  Invite link (anyone, anywhere):
    ${invite}

  Desktop ET: Legacy 2.86.2 players:
    /connect ${addr}${password ? `\n    /password ${password}` : ''}

  Admin from the game console:  /rconpassword ${rconPassword}   then  /rcon map radar
  Through the relay at ${relayBase}. Press Ctrl+C to stop.
`);
	});
	agent.on('down', (reason) => console.error(`etjs host: ${reason}`));
	agent.on('error', (message) => {
		console.error(`etjs host: the relay refused the game: ${message}`);
		stop(1);
	});
} else {
	const invite = `${webBase}/play/?connect=${encodeURIComponent(serverAddr)}${password ? `&password=${password}` : ''}`;
	console.log(`
  ${hostname} is up on ${map}  (${players} players${password ? ', private' : ', open'}${opts.public ? ', listed publicly' : ''})

  Invite link (send to friends on your network):
    ${invite}

  Desktop ET: Legacy 2.86.2 players:
    /connect ${serverAddr}${password ? `\n    /password ${password}` : ''}

  Admin from the game console:  /rconpassword ${rconPassword}   then  /rcon map radar
  Friends over the internet: start with --relay <etjs site>, or forward TCP ${webPort}
  and UDP ${gamePort} on your router. Press Ctrl+C to stop.
`);
}
