#!/usr/bin/env node
// Shows a match report (saved on the room page) as tables, to find the cause of lag:
//   node scripts/read-report.mjs etjs-match-….json [--all]
// Without --all, only the rows that stand out.

import { readFileSync } from 'node:fs';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
	console.error('usage: node scripts/read-report.mjs <report.json> [--all]');
	process.exit(1);
}
const saved = JSON.parse(readFileSync(file, 'utf8'));
const report = saved.match ?? saved; // a problem report may have one in it
if (!report.players) {
	console.error('There are no notes of a match in this file.');
	process.exit(1);
}
const all = flags.includes('--all');
// names and texts come from other players' browsers: keep them from controlling the terminal
const plain = (value) => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
const percent = (part, whole) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);
const clock = (time) => new Date(time).toLocaleTimeString([], { hour12: false });

console.log(`${plain(report.format)} on ${plain(report.map)}, ${plain(report.started)}, saved by the ${plain(report.role)}`);
for (const [who, { name, entries }] of Object.entries(report.players)) {
	console.log(`\n=== ${plain(name)} (${plain(who)})`);
	const about = entries.find((entry) => entry.about)?.about;
	if (about) {
		console.log(Object.entries(about).filter(([, value]) => value).map(([key, value]) => `${plain(key)}: ${plain(value)}`).join('\n'));
	}
	const rows = entries.filter((entry) => entry.game ?? entry.server ?? entry.event ?? entry.mark).sort((a, b) => a.time - b.time).map((entry) => {
		const at = clock(entry.time);
		if (entry.mark) {
			return { bad: true, text: `${at}  >>> the player marked lag here` };
		}
		if (entry.event) {
			return { bad: true, text: `${at}  ${plain(entry.event)}` };
		}
		if (entry.server) {
			const { busy, longest, late, guests } = entry.server;
			return { bad: busy > 40 || longest > 20 || late > 25, text: `${at}  busy ${busy}%  longest frame ${longest} ms  latest start ${late} ms  guests ${guests}` };
		}
		const { game, net = {} } = entry;
		const frozen = percent(game.waiting, game.inMatch);
		const late = percent(game.latePictures, game.pictures);
		return {
			bad: Boolean(game.playing && !entry.hidden && (frozen > 1 || late > 5 || game.lost > 2 || net.gapMax > 100 || net.dropped > 0 || net.rtt > 120)),
			text: `${at}  ${entry.hidden ? 'tab hidden  ' : ''}${Math.round(game.pictures / 5)} fps of ${Math.round(game.screen)} (${late}% late, longest ${game.longestGap} ms, work ${game.work} ms)`
				+ `  ping ${game.ping} rtt ${net.rtt ?? '-'} ${plain(net.route)}  updates ${game.updates} lost ${game.lost} gap ${net.gap50}/${net.gap95}/${net.gapMax} ms`
				+ `  others frozen ${frozen}% held ${game.held} ms  ${plain(entry.size)}`,
		};
	});
	const shown = rows.filter((row) => all || row.bad);
	console.log(shown.map((row) => row.text).join('\n') || 'nothing stands out');
	console.log(`(${shown.length} of ${rows.length} rows)`);
}
