// Real Chromes for the tests, each with a profile of its own, driven through
// Chrome's DevTools protocol. Used by attack-test.mjs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const results = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'etjs-browser-test'));
fs.mkdirSync(results, { recursive: true });
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = performance.now();
export const say = (...text) => console.log(`${((performance.now() - started) / 1000).toFixed(1).padStart(5)}s`, ...text);
const browsers = [];
const children = [];
process.on('exit', () => children.forEach((child) => child.kill())); // also after a crash
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
	process.on(signal, () => process.exit(1));
}

/** An etjs server for this test, on a free port. It has the game packs of the installed game. */
export async function startSite() {
	const port = await new Promise((resolve) => {
		const probe = net.createServer().listen(0, '127.0.0.1', () => {
			const { port: free } = probe.address();
			probe.close(() => resolve(free));
		});
	});
	const child = spawn(process.execPath, [fileURLToPath(new URL('../gateway/src/server.mjs', import.meta.url))], {
		env: { ...process.env, ETJS_HOST: '127.0.0.1', ETJS_PORT: String(port), ETJS_STATE_DIR: path.join(results, 'gateway') },
		stdio: ['ignore', 'ignore', 'inherit'],
	});
	children.push(child);
	const address = `http://127.0.0.1:${port}/`;
	for (let tries = 0; tries < 50; tries++) {
		await sleep(100);
		const list = await fetch(`${address}data/manifest.json`).then((response) => response.json()).catch(() => null);
		if (list) {
			if (!list.files?.some((file) => file.path === 'etmain/pak0.pk3')) {
				throw new Error('No game packs: set ETJS_DATA_DIR to the folder with etmain/pak0.pk3.');
			}
			return address;
		}
	}
	throw new Error('The etjs server did not start.');
}

// One after the other, until each has drawn something: macOS keeps one shader
// cache for all Chromes, and those that start together can lock each other out.
let starting = Promise.resolve();
export function openBrowser(name) {
	const next = starting.then(() => startBrowser(name));
	starting = next.catch(() => {});
	return next;
}

async function startBrowser(name) {
	const profile = path.join(results, `profile-${name}`);
	fs.mkdirSync(profile, { recursive: true });
	fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
	const child = spawn(CHROME, [
		'--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
		'--window-size=1280,800', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank',
	], { stdio: 'ignore' });
	children.push(child);
	let port = '';
	for (let tries = 0; !port && tries < 100; tries++) {
		await sleep(100);
		port = fs.existsSync(path.join(profile, 'DevToolsActivePort')) ? fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] : '';
	}
	if (!port) {
		throw new Error(`${name}: Chrome did not start. Is one still open with ${profile}?`);
	}
	const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(({ type }) => type === 'page');
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve) => { socket.onopen = resolve; });
	const waiting = new Map();
	const problems = new Set();
	let id = 0;
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${name}: no answer to ${method} in 20 s`)), 20_000);
		waiting.set(++id, ({ result, error }) => {
			clearTimeout(timer);
			return error ? reject(new Error(`${method}: ${error.message}`)) : resolve(result);
		});
		socket.send(JSON.stringify({ id, method, params }));
	});
	socket.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.id) {
			waiting.get(message.id)?.(message);
			waiting.delete(message.id);
		} else if (message.method === 'Runtime.exceptionThrown') {
			problems.add(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
		} else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
			problems.add(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
		} else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
			problems.add(message.params.entry.text);
		} else if (message.method === 'Page.javascriptDialogOpening') {
			send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); // it may be gone already
		}
	};
	await Promise.all(['Page', 'Runtime', 'Log'].map((domain) => send(`${domain}.enable`)));
	await send('Emulation.setFocusEmulationEnabled', { enabled: true });
	const browser = {
		name, problems, send,
		async run(expression) {
			const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
			if (exceptionDetails) {
				throw new Error(`${name}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
			}
			return result.value;
		},
		/** Wait until something is true. */
		async until(expression, what, seconds = 30) {
			const end = performance.now() + seconds * 1000;
			while (!await browser.run(expression).catch(() => false)) {
				if (performance.now() > end) {
					const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
					fs.writeFileSync(path.join(results, `${name}-stuck.jpg`), Buffer.from(data, 'base64'));
					const log = await browser.run('["notice", "status", "lost-title", "lost-text", "room-match"].map((id) => document.getElementById(id)?.textContent).join(" | ") + "\\n" + (window.etjsLog?.() ?? "").split("\\n").slice(-15).join("\\n")');
					throw new Error(`${name}: not ${what} after ${seconds} s. ${log}`);
				}
				await sleep(100);
			}
			say(`${name}: ${what}`);
		},
	};
	browsers.push(browser);
	await browser.run("(() => { const gl = document.createElement('canvas').getContext('webgl2'); gl.clear(gl.COLOR_BUFFER_BIT); gl.finish(); })()");
	return browser;
}

/** Run the test, then report and close every browser. The test returns whether all is well. */
export async function finish(test, seconds) {
	let good = false;
	try {
		good = await Promise.race([test(), sleep(seconds * 1000).then(() => { throw new Error(`not done after ${seconds} s`); })]);
	} catch (error) {
		console.error(error.message);
	}
	for (const { name, problems } of browsers) {
		for (const problem of problems) {
			console.log(`${name} console: ${String(problem).slice(0, 200)}`);
		}
	}
	say(good ? 'passed' : 'FAILED');
	process.exit(good ? 0 : 1);
}
