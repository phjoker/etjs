import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { download, mirrorFiles, verify } from '../../web/public/game-files.js';

const CONTENT = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7) & 0xff));

async function withServer(handler, run) {
	const requests = [];
	const server = http.createServer((req, res) => {
		requests.push(req.headers.range ?? '');
		handler(req, res, requests.length);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		await run({ path: 'etmain/pak0.pk3', size: CONTENT.length, url: `http://127.0.0.1:${server.address().port}/pak0.pk3` }, requests);
	} finally {
		server.closeAllConnections();
		server.close();
	}
}

/** Send half of what is left, then drop the connection. */
function sendHalf(res, status, from) {
	res.writeHead(status, { 'Content-Length': CONTENT.length - from });
	res.write(CONTENT.subarray(from, from + Math.ceil((CONTENT.length - from) / 2)), () => setTimeout(() => res.destroy(), 50));
}

test('the mirror address is a folder of unmodified release files', () => {
	const files = mirrorFiles('https://mirror.example/et/');
	assert.deepEqual(files.map((f) => f.url), ['pak0', 'pak1', 'pak2'].map((n) => `https://mirror.example/et/etmain/${n}.pk3`));
	assert.ok(files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.size > 0));
});

test('a dropped download continues where it stopped', async () => {
	await withServer((req, res, n) => {
		const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
		if (n < 3) {
			sendHalf(res, from ? 206 : 200, from);
		} else {
			res.writeHead(206, { 'Content-Length': CONTENT.length - from });
			res.end(CONTENT.subarray(from));
		}
	}, async (file, requests) => {
		let progress = 0;
		const bytes = await download(file, (n) => { progress += n; }, { retryMs: 1 });
		assert.ok(CONTENT.equals(bytes));
		assert.equal(progress, CONTENT.length);
		assert.equal(requests[0], '');
		assert.match(requests[1], /^bytes=[1-9]/);
	});
});

test('a server without partial downloads starts over', async () => {
	await withServer((req, res, n) => {
		if (n === 1) {
			sendHalf(res, 200, 0);
		} else {
			res.writeHead(200, { 'Content-Length': CONTENT.length });
			res.end(CONTENT);
		}
	}, async (file) => {
		let progress = 0;
		const bytes = await download(file, (n) => { progress += n; }, { retryMs: 1 });
		assert.ok(CONTENT.equals(bytes));
		assert.equal(progress, CONTENT.length);
	});
});

test('missing and oversized files fail at once, a broken server after a few tries', async () => {
	await withServer((req, res) => res.writeHead(404).end(), async (file, requests) => {
		await assert.rejects(download(file, () => {}, { retryMs: 1 }), /HTTP 404/);
		assert.equal(requests.length, 1);
	});
	await withServer((req, res) => res.writeHead(200).end(CONTENT), async (file, requests) => {
		await assert.rejects(download({ ...file, size: 1000 }, () => {}, { retryMs: 1 }), /larger than expected/);
		assert.equal(requests.length, 1);
	});
	await withServer((req, res) => res.writeHead(503).end(), async (file, requests) => {
		await assert.rejects(download(file, () => {}, { retryMs: 1 }), /HTTP 503/);
		assert.equal(requests.length, 5);
	});
});

test('only the original file is accepted', async () => {
	const file = { path: 'etmain/pak0.pk3', sha256: createHash('sha256').update(CONTENT).digest('hex') };
	await verify(file, new Uint8Array(CONTENT));
	const changed = new Uint8Array(CONTENT);
	changed[5] ^= 1;
	await assert.rejects(verify(file, changed), /not the original file/);
});
