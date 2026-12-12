// Landing page: live server board and stats.

import { setupAmbience } from '/assets/ambience.js';
import { fetchServers, incompatibility, playUrl, renderColored, stripColors } from '/assets/servers.js';

const $ = (id) => document.getElementById(id);
setupAmbience($('site-sound'));
let data = null;

function cell(className, text) {
	const td = document.createElement('td');
	if (className) {
		td.className = className;
	}
	if (text !== undefined) {
		td.textContent = text;
	}
	return td;
}

function render() {
	if (!data) {
		return;
	}
	const rows = $('server-rows');
	const query = $('filter').value.trim().toLowerCase();
	const onlyReady = $('only-ready').checked;
	const hideEmpty = $('hide-empty').checked;
	const list = data.servers.filter((s) =>
		(!onlyReady || s.compatible) &&
		(!hideEmpty || s.humans > 0) &&
		(!query || stripColors(s.name).toLowerCase().includes(query) || s.map.toLowerCase().includes(query)));

	rows.textContent = '';
	if (list.length === 0) {
		const tr = document.createElement('tr');
		const td = cell('empty', 'No servers match. Try clearing the filters.');
		td.colSpan = 5;
		tr.append(td);
		rows.append(tr);
	}
	for (const s of list.slice(0, 60)) {
		const reason = incompatibility(s, data.version);
		const tr = document.createElement('tr');
		tr.className = reason ? 'is-native' : '';

		const nameCell = cell('name-cell');
		const name = document.createElement('span');
		name.className = 'name';
		renderColored(name, s.name, 'paper');
		const addr = document.createElement('span');
		addr.className = 'addr';
		addr.textContent = s.addr;
		nameCell.append(name, addr);

		const players = cell('players');
		const count = document.createElement('b');
		count.textContent = String(s.humans);
		const max = Math.max(s.max, 1);
		const fill = document.createElement('span');
		fill.className = 'fill';
		const humansBar = document.createElement('i');
		humansBar.className = 'humans';
		humansBar.style.width = `${Math.min(100, (100 * s.humans) / max)}%`;
		const botsBar = document.createElement('i');
		botsBar.style.width = `${Math.min(100, (100 * s.bots) / max)}%`;
		fill.append(humansBar, botsBar);
		players.append(count, `${s.bots ? ` + ${s.bots} bots` : ''} / ${s.max}`, fill);

		const status = cell();
		const tag = document.createElement('span');
		tag.className = `tag ${reason === 'Password' ? 'tag--lock' : reason ? 'tag--no' : 'tag--ok'}`;
		tag.textContent = reason || 'Browser-ready';
		status.append(tag);

		const join = cell('join');
		if (!reason) {
			const a = document.createElement('a');
			a.className = 'btn btn--small';
			a.href = playUrl(s.addr);
			a.textContent = 'Join';
			join.append(a);
		}
		tr.append(nameCell, cell('map', s.map), players, status, join);
		rows.append(tr);
	}
	$('board-summary').textContent = `${list.length} of ${data.servers.length} servers`;
}

// every 30 s; every 2 s while HQ has no list yet (just started or unreachable)
const REFRESH_MS = 30_000;
const RETRY_MS = 2_000;
let retries = 0;

async function refresh() {
	// the GitHub Pages copy has no gateway to ask
	if ('static' in document.documentElement.dataset) {
		$('board-summary').textContent = 'The live server list runs on an etjs server: see the quick start';
		return;
	}
	let next = REFRESH_MS;
	try {
		data = await fetchServers();
		for (const el of document.querySelectorAll('[data-stat]')) {
			el.textContent = data.totals[el.dataset.stat].toLocaleString();
		}
		if (data.servers.length === 0) {
			$('board-summary').textContent = 'Waiting for the master server…';
			next = retries++ < 15 ? RETRY_MS : REFRESH_MS;
		} else {
			retries = 0;
			render();
		}
	} catch (error) {
		$('board-summary').textContent = 'HQ unreachable';
		console.warn(error);
		next = retries++ < 15 ? RETRY_MS : REFRESH_MS;
	}
	setTimeout(refresh, next);
}

for (const id of ['filter', 'only-ready', 'hide-empty']) {
	$(id).addEventListener('input', render);
}
refresh();
