#!/usr/bin/env node
// Plays an unfriendly guest against a room in real Chromes: a stolen place, a
// made-up player, far too many packets, a way back in after being removed. Then
// the map changes, and the match server and the engine crash. Needs the built
// client, the game packs (ETJS_DATA_DIR), Chrome and the relays in config.js.
//   node scripts/attack-test.mjs [folder for results]
// ETJS_PUBLIC_DIR tests another copy of web/public, for example an older one.
import { finish, openBrowser, say, sleep, startSite } from './browsers.mjs';

const STATS = 'JSON.parse(etl.UTF8ToString(etl._Sys_EmscriptenStats()))';
const IN_GAME = `Boolean(window.etl && ${STATS}.playing && document.getElementById("lost").hidden)`;
const LOST = '(document.getElementById("lost").hidden ? "" : document.getElementById("lost-title").textContent + ": " + document.getElementById("lost-text").textContent)';

let good = true;
function check(safe, what) {
	good &&= Boolean(safe);
	say(`${safe ? 'ok      ' : 'NOT SAFE'} ${what}`);
}

const TRICK = 'A#9 10.1.1.9 1 0 Nobody'; // the # becomes a line break
async function open(browser, address, name = browser.name) {
	await browser.send('Page.navigate', { url: address });
	await browser.until('document.readyState === "complete" && document.getElementById("go")?.textContent !== "Deploy"', 'on the page', 10);
	await browser.run(`document.getElementById("name").value = ${JSON.stringify(name)}; document.getElementById("share").checked = false; localStorage.setItem("etjs.share", "0")`);
}
const start = async (browser) => {
	await browser.run('document.getElementById("go").click()');
	await browser.until(IN_GAME, 'in the game', 45);
};

// what an unfriendly page adds to the real one
const TOOLS = `{
	const { send } = RTCDataChannel.prototype;
	RTCDataChannel.prototype.send = function (data) {
		if (this.label === 'game') { window.gameChannel = this; }
		return send.call(this, data);
	};
	window.Worker = class extends Worker { constructor(...all) { super(...all); window.server = this; } };
	// the engine keeps its memory to itself
	const { Memory, instantiate, instantiateStreaming } = WebAssembly;
	WebAssembly.Memory = function (...all) { return window.engineMemory = new Memory(...all); };
	const look = (result) => { window.engineMemory ??= (result.instance ?? result).exports?.memory; return result; };
	WebAssembly.instantiate = (...all) => instantiate(...all).then(look);
	WebAssembly.instantiateStreaming = (...all) => instantiateStreaming(...all).then(look);
	window.nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	/** Listen where the room meets. */
	window.listen = async (code) => {
		const { meet } = await import('/rooms/meeting.js');
		const { config } = await import('/config.js');
		window.heard = []; window.relaysReady = 0;
		window.meeting = await meet({ code, relays: config.rooms.relays, onMessage: (m) => heard.push(m), onRelays: (n) => { relaysReady = n; } });
	};
	/** A connection of our own, and its description. */
	window.prepare = async () => {
		const mine = new RTCPeerConnection();
		mine.createDataChannel('game', { ordered: false, maxRetransmits: 0 });
		const room = mine.createDataChannel('room');
		await mine.setLocalDescription(await mine.createOffer());
		await nap(1000);
		return { mine, room, sdp: mine.localDescription.sdp };
	};
	/** Send an offer until the host answers it. */
	window.ask = async (offer) => {
		for (let i = 0; i < 4; i++) {
			await meeting.send({ offer });
			await nap(1000);
			const answer = heard.find((m) => m.answer && m.attempt === offer.attempt);
			if (answer) { return answer.sdp; }
		}
		return '';
	};
	/** Whether the host lets this connection in. */
	window.enter = async ({ mine, room }, sdp) => {
		let info = '';
		room.onmessage = ({ data }) => { info ||= data; };
		await mine.setRemoteDescription({ type: 'answer', sdp });
		for (let i = 0; i < 40 && !info; i++) { await nap(100); }
		return info;
	};
}`;

await finish(async () => {
	const address = await startSite();
	const host = await openBrowser('Hosty');
	const guest = await openBrowser('Guesty');
	const thief = await openBrowser('Thirdy');
	for (const browser of [host, guest, thief]) {
		await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: TOOLS });
	}
	await open(host, `${address}room/`);
	await start(host);
	const link = await host.run('location.href');
	const code = JSON.stringify(link.split('#')[1]);
	await Promise.all([
		open(guest, link, TRICK).then(() => start(guest)),
		thief.send('Page.navigate', { url: address }).then(async () => {
			await thief.until('document.readyState === "complete"', 'on the website');
			await thief.run(`listen(${code})`);
			await thief.until('relaysReady > 1', 'listening at the relays');
		}),
	]);

	// Someone with the link reads the ids at the relays, and asks for a place
	// with one of them while the room is locked for new players.
	await guest.run('window.old = true; setTimeout(() => location.reload(), 0)');
	await thief.until('heard.some((m) => m.offer)', 'reading the id of a guest', 15);
	await guest.until(`!window.old && ${IN_GAME}`, 'back in the game', 40);
	await host.run('document.getElementById("lock-room").click()');
	const stolen = await thief.run(`(async () => {
		const { offer } = heard.find((m) => m.offer);
		const connection = await prepare();
		const sdp = await ask({ ...offer, attempt: '00112233aabbccdd', sdp: connection.sdp });
		return sdp && await enter(connection, sdp);
	})()`);
	check(!stolen, `nobody gets into a locked room with another guest's id${stolen ? `: the host said ${stolen}` : ''}`);
	check(await guest.run(IN_GAME), 'the guest keeps their place');
	await thief.send('Page.navigate', { url: 'about:blank' });
	await guest.until(IN_GAME, 'in the game', 40);

	// a name that looks like another line of the host's list of players
	await guest.run(`(async () => {
		const command = (text) => { const at = etl.stringToNewUTF8(text); etl._Sys_EmscriptenCommand(at); etl._free(at); };
		const text = new TextEncoder().encode(${JSON.stringify(TRICK)});
		const heap = new Uint8Array(engineMemory.buffer);
		for (let at = heap.indexOf(65); at >= 0; at = heap.indexOf(65, at + 1)) {
			// only the setting itself: packets are decoded with the text of messages that have the name in them
			if (text.every((byte, i) => heap[at + i] === byte) && ![32, 34, 92].includes(heap[at - 1])) { heap[at + 1] = 10; }
		}
		command('rate ' + (20_000 + Math.floor(Math.random() * 9999))); // another value than last time, so the settings are sent
	})()`);
	// the server takes new settings every 5 s at most
	await host.until('/A/.test(document.querySelector("#panel-players li:nth-child(2)").textContent) && !document.getElementById("panel-players").textContent.includes("#")', 'told the new name', 10);
	const names = await host.run('[...document.querySelectorAll("#panel-players li")].map((item) => item.textContent)');
	say('the host sees', JSON.stringify(names));
	if (!await guest.run(IN_GAME)) {
		throw new Error(`the guest is out of the match: ${await guest.run('document.getElementById("notice").textContent')}\n${await host.run('etjsLog().split("\\n").slice(-25).join("\\n")')}`);
	}
	check(names.length === 2 && names[1].includes('A'), 'a name can not add a player to the list');

	await host.run(STATS);
	await guest.run(`window.flooded = 0; window.flood = setInterval(() => {
		const text = ['rcon x map oasis', 'getstatus', 'getinfo xxx', 'getchallenge 1', 'connect "x"', 'ipAuthorize 1 x'];
		for (let i = 0; i < 60 && gameChannel.readyState === 'open' && gameChannel.bufferedAmount < 200000; i++) {
			const junk = crypto.getRandomValues(new Uint8Array(30 + Math.floor(Math.random() * 1300)));
			if (i % 2) { junk.set([255, 255, 255, 255]); junk.set(new TextEncoder().encode(text[i % text.length]), 4); }
			gameChannel.send(junk); flooded++;
		}
	}, 5); 1`);
	await sleep(6500); // the server says every 5 s how busy it was
	const { pictures, latePictures, longestGap } = await host.run(STATS);
	const busy = (await host.run('etjsLog()')).split('\n').filter((line) => /busy/.test(line)).at(-1);
	say(`${await guest.run('clearInterval(flood); flooded')} packets from the guest; the host: ${pictures} pictures, ${latePictures} late, longest gap ${longestGap} ms; ${busy}`);
	if (await guest.run('flooded') < 10_000) {
		throw new Error('there was no flood: the test itself is wrong');
	}
	check(await host.run(IN_GAME), 'the match goes on in a flood');
	await guest.run('window.old = true; setTimeout(() => location.reload(), 0)');
	await guest.until(`!window.old && ${IN_GAME}`, 'back in the game', 40);

	// A guest prepares another connection, is removed, and only then uses it.
	await guest.run(`(async () => {
		await listen(${code});
		for (let i = 0; i < 50 && relaysReady < 2; i++) { await nap(100); }
		await nap(700);
		const { id, key } = JSON.parse(sessionStorage.getItem('etjs.room'));
		window.spare = await prepare();
		const attempt = '0011223344556677';
		const offer = key
			? await (await (await import('/rooms/identity.js')).createIdentity(key)).signOffer(attempt, spare.sdp)
			: { id, attempt, sdp: spare.sdp };
		window.spareAnswer = await ask(offer);
	})()`);
	if (!await guest.run('spareAnswer')) {
		throw new Error('the guest got no second connection: the test itself is wrong');
	}
	await host.run(`(async () => {
		document.querySelector('#panel-players li:nth-child(2) button').click();
		document.querySelector('#panel-players button[data-action="kick"]').click();
	})()`);
	await guest.until(`/removed you/.test(${LOST})`, 'removed from the room', 10);
	await sleep(700);
	const back = await guest.run('enter(spare, spareAnswer)');
	check(!back, `a removed player does not come back${back ? `: the host said ${back}` : ''}`);

	// what a vote does: another map with other rules
	await host.run('server.postMessage({ command: "set g_customConfig etjs2" }); server.postMessage({ command: "map oasis" })');
	await host.until('document.getElementById("panel-match").textContent === "2v2 · Siwa Oasis"', 'told what is played now', 10);
	await host.until(IN_GAME, 'in the next match', 20);

	await host.run('server.postMessage({ command: "killserver" })');
	await sleep(2500);
	const stopped = await host.run(LOST);
	check(stopped, `the host is told that the match server stopped (${stopped})`);
	await host.run('document.getElementById("lost").hidden = true; setTimeout(() => { throw new WebAssembly.RuntimeError("only a test"); }, 0)');
	await sleep(500);
	const crashed = await host.run(LOST);
	check(crashed, `the player is told that the engine crashed (${crashed})`);
	return good;
}, 170);
