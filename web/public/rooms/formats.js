// What a room can play: the six maps of the original game, 1v1 to 6v6, on
// ET: Legacy's competition rules (based on the ETPro ones): Stopwatch, where
// both teams attack once and the faster one wins. The rules are made by
// scripts/build-client.sh.

import { PORT } from './packets.js';

export const FORMATS = [
	{ id: '1v1', side: 1, rules: 'etjs1' },
	{ id: '2v2', side: 2, rules: 'etjs2' },
	{ id: '3v3', side: 3, rules: 'etjs3' },
	{ id: '4v4', side: 4, rules: 'etjs4' },
	{ id: '5v5', side: 5, rules: 'etjs5' },
	{ id: '6v6', side: 6, rules: 'etjs6' },
];

export const MAPS = [
	{ id: 'radar', name: 'Würzburg Radar' },
	{ id: 'oasis', name: 'Siwa Oasis' },
	{ id: 'goldrush', name: 'Gold Rush' },
	{ id: 'battery', name: 'Seawall Battery' },
	{ id: 'fueldump', name: 'Fuel Dump' },
	{ id: 'railgun', name: 'Rail Gun' },
];

const SPECTATORS = 4;
/** Player slots of the server: fixed while it runs, so enough for any format. */
export const SLOTS = 12 + SPECTATORS;

export const findFormat = (id) => FORMATS.find((format) => format.id === id) ?? FORMATS[2];
export const findMap = (id) => MAPS.find((map) => map.id === id) ?? MAPS[0];

/** Engine arguments of a room's server. Only known values get in here. */
export function serverArgs({ map, format }) {
	const settings = {
		ttycon: 0,
		dedicated: 1,
		fs_basepath: '/etl',
		fs_homepath: '/home',
		net_port: PORT,
		sv_hostname: 'etjs room',
		sv_maxclients: SLOTS,
		sv_allowDownload: 0, // every player has the same files
		sv_advert: 0, // a private room: not on any server list
		g_minGameClients: 2, // "waiting on 2 players" before anyone has picked a team
		g_customConfig: findFormat(format).rules,
	};
	return [
		...Object.entries(settings).flatMap(([name, value]) => ['+set', name, String(value)]),
		'+map', findMap(map).id,
	];
}

/**
 * Votes a player can call from the page: the ones ET: Legacy's competition
 * rules allow and teams use. More than half of the players have to agree.
 */
export const VOTES = [
	...MAPS.map(({ id, name }) => ({ name: `Play ${name}`, command: `callvote map ${id}` })),
	{ name: 'Restart this round', command: 'callvote maprestart' },
	{ name: 'Start the match over', command: 'callvote matchreset' },
	{ name: 'Swap sides', command: 'callvote swapteams' },
	{ name: 'Coin toss', command: 'callvote cointoss' },
	{ name: 'Give up this round', command: 'callvote surrender' },
];

/** What the host can do without a vote. */
export const HOST_COMMANDS = { pause: 'ref pause', resume: 'ref unpause', swap: 'swap_teams', over: 'reset_match' };

/**
 * What a line of the server's console says about the match, if anything: votes
 * can change it. Only whole lines count: chat is in there too.
 */
export function matchFromLog(line) {
	const text = line.replace(/\x1b\[[\d;]*m|\^./g, '').trim().replace(/^\d+\s+/, '');
	const map = MAPS.find(({ id }) => text === `Server: ${id}`);
	const format = FORMATS.find(({ side }) => text === `Config name is: etjs rooms ${side}on${side}`);
	return { ...map && { map: map.id }, ...format && { format: format.id } };
}

/** Server commands that start a (new) match. */
export const matchCommands = ({ map, format }) => [`set g_customConfig ${findFormat(format).rules}`, `map ${findMap(map).id}`];
