import assert from 'node:assert/strict';
import test from 'node:test';
import { createPacer } from '../../web/public/pace.js';
import { toStage } from '../../web/public/stage.js';
import { chatCommand, stickPosition } from '../../web/public/touch.js';

let seed = 1;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** A pretend screen and graphics card: cost(scale) is what one picture takes in ms. */
function play({ cost, work = 3, refresh = 1000 / 60, seconds, pacer, state = { time: 1000, busy: 0, scale: 1 } }) {
	const game = pacer ?? createPacer({ setScale: (to) => { state.scale = to; }, busy: () => state.busy });
	for (const end = state.time + seconds * 1000; state.time < end;) {
		state.time += refresh * Math.max(1, Math.ceil(cost(state.scale) / refresh - 1e-9));
		state.busy += work;
		game.frame(state.time);
	}
	return { pacer: game, state };
}

test('the picture stays sharp when the graphics card keeps up', () => {
	assert.equal(play({ cost: () => 8, seconds: 60 }).state.scale, 1);
});

test('a slow graphics card gets fewer pixels until its pictures are in time', () => {
	const card = (scale) => 12 + 12 * scale * scale + (random() < 0.7 ? -10 : 0); // sometimes fast
	const { state } = play({ cost: card, seconds: 15 });
	assert.ok(state.scale < 0.75, `still ${state.scale}`);
	assert.ok(state.scale >= 0.5);
});

test('after a heavy scene the picture gets sharp again', () => {
	let heavy = true;
	const cost = (scale) => (heavy && scale > 0.8 && random() < 0.5 ? 20 : 8);
	const { pacer, state } = play({ cost, seconds: 10 });
	assert.ok(state.scale < 0.9);
	heavy = false;
	play({ cost, seconds: 400, pacer, state });
	assert.equal(state.scale, 1);
});

test('when fewer pixels do not help the picture goes back to sharp', () => {
	const { state } = play({ cost: () => (random() < 0.4 ? 20 : 8), seconds: 20 });
	assert.equal(state.scale, 1);
});

test('a busy processor is not the fault of the pixels', () => {
	assert.equal(play({ cost: () => (random() < 0.5 ? 20 : 8), work: 14, seconds: 30 }).state.scale, 1);
});

test('a hidden tab or a map being loaded does not count', () => {
	const { pacer, state } = play({ cost: () => 8, seconds: 5 });
	for (let i = 0; i < 20; i++) {
		state.time += 1000;
		pacer.frame(state.time);
	}
	assert.equal(state.scale, 1);
});

test('the stick: nothing near the middle, full speed at the edge, sprint beyond it', () => {
	assert.deepEqual(stickPosition(3, 3), { right: 0, forward: 0, sprint: false });
	const ahead = stickPosition(0, -58);
	assert.ok(Math.abs(ahead.forward - 1) < 1e-9 && Math.abs(ahead.right) < 1e-9 && !ahead.sprint);
	assert.equal(stickPosition(0, -100).sprint, true);
	assert.equal(stickPosition(0, 100).sprint, false); // not backwards
	const { right, forward } = stickPosition(300, -300);
	assert.ok(Math.hypot(right, forward) <= 1 + 1e-9);
});

test('a chat message cannot run another command', () => {
	assert.equal(chatCommand('hi "; quit\nkill', false), 'say "hi    quit kill"');
	assert.equal(chatCommand('  ', true), '');
	assert.equal(chatCommand('go', true), 'say_team "go"');
});

test('touches on an upright phone land on the turned page', () => {
	assert.deepEqual(toStage(400, 0, true, 400), [0, 0]); // top right of the screen: top left of the game
	assert.deepEqual(toStage(0, 800, true, 400), [800, 400]);
	assert.deepEqual(toStage(5, 6, false, 400), [5, 6]);
});
