// Controls for phones and tablets: a stick under the left thumb, aiming with
// the right one, and buttons. In the game's menus a finger is the mouse.

import { toStage } from './stage.js';

const STICK = 58; // px from its middle to full speed
const DEAD = 0.14;
const SPRINT = 1.4; // pushed this far past the middle: sprint
const SCREENS = ['match', 'menu', 'other'];

// what the buttons do: [press, let go]
const HOLD = {
	fire: ['+attack', '-attack'],
	jump: ['+moveup', '-moveup'],
	prone: ['+prone', '-prone'],
	use: ['+activate', '-activate'],
	reload: ['+reload', '-reload'],
	scores: ['+scores', '-scores'],
};
const TAP = {
	aim: 'weapalt',
	team: 'openlimbomenu',
	ready: 'ready',
	yes: 'vote yes',
	no: 'vote no',
	knife: 'weaponbank 1',
	pistol: 'weaponbank 2',
	gun: 'weaponbank 3',
	grenade: 'weaponbank 4',
	kit: 'weaponbank 5',
	tool: 'weaponbank 6',
	special: 'weaponbank 7',
};

/** How far the stick is pushed: right, forward (-1 to 1), and whether to sprint. */
export function stickPosition(dx, dy) {
	const far = Math.hypot(dx, dy) / STICK;
	if (far < DEAD) {
		return { right: 0, forward: 0, sprint: false };
	}
	const speed = Math.min(1, (far - DEAD) / (1 - DEAD));
	const angle = Math.atan2(-dy, dx);
	return { right: Math.cos(angle) * speed, forward: Math.sin(angle) * speed, sprint: far > SPRINT && Math.sin(angle) > 0.5 };
}

/** A chat line as a console command: nothing in it can end the text and start another command. */
export function chatCommand(text, team) {
	const plain = text.replace(/[\x00-\x1f\x7f"\;]/g, ' ').trim().slice(0, 140);
	return plain ? `${team ? 'say_team' : 'say'} "${plain}"` : '';
}

/**
 * @param {object} options
 * @param {HTMLElement} options.layer #touch on the page
 * @param {HTMLCanvasElement} options.canvas
 * @param {object} options.Module the engine, started with touch: true
 * @param {(command: string) => void} options.run run a console command
 * @param {() => number} options.aimSpeed
 */
export function startTouch({ layer, canvas, Module, run, aimSpeed }) {
	const fingers = new Map(); // pointer id -> what it does
	const stick = layer.querySelector('.touch__stick');
	const knob = stick.querySelector('i');
	const crouch = layer.querySelector('[data-do="crouch"]');
	let sprinting = false;
	let crouching = false;
	let now = '';

	const move = ({ right, forward, sprint }) => {
		Module._Sys_EmscriptenMove(right, forward);
		if (sprint !== sprinting) {
			sprinting = sprint;
			run(sprint ? '+sprint' : '-sprint');
			stick.classList.toggle('touch__stick--sprint', sprint);
		}
	};
	const setCrouch = (on) => {
		if (on !== crouching) {
			crouching = on;
			run(on ? '+movedown' : '-movedown');
			crouch.setAttribute('aria-pressed', String(on));
		}
	};
	const look = (dx, dy) => {
		const speed = aimSpeed();
		Module.etjsMouse.x += dx * speed;
		Module.etjsMouse.y += dy * speed;
	};
	const tapMenu = (x, y, button) => {
		const [left, top, width, height] = [canvas.offsetLeft, canvas.offsetTop, canvas.offsetWidth, canvas.offsetHeight];
		Module._Sys_EmscriptenTap((x - left) / width, (y - top) / height, button);
	};

	function release(id) {
		const finger = fingers.get(id);
		if (!finger) {
			return;
		}
		fingers.delete(id);
		finger.button?.classList.remove('is-down');
		if (finger.up) {
			run(finger.up);
		}
		if (finger.kind === 'stick') {
			move({ right: 0, forward: 0, sprint: false });
			stick.classList.remove('is-down');
			knob.style.translate = '';
			stick.style.left = '';
			stick.style.top = '';
		} else if (finger.kind === 'menu') {
			tapMenu(finger.x, finger.y, 0);
		}
	}

	layer.addEventListener('pointerdown', (event) => {
		const button = event.target.closest('[data-do]');
		if (!button && event.target.closest('form')) {
			return; // typing a message
		}
		event.preventDefault();
		const [x, y] = toStage(event.clientX, event.clientY);
		const finger = { kind: 'look', x, y, button };
		layer.setPointerCapture?.(event.pointerId);
		if (button) {
			const what = button.dataset.do;
			button.classList.add('is-down');
			finger.kind = what === 'fire' ? 'look' : 'button'; // aim on while firing
			if (HOLD[what]) {
				run(HOLD[what][0]);
				finger.up = HOLD[what][1];
				if (what === 'jump' || what === 'prone') {
					setCrouch(false);
				}
			} else if (TAP[what]) {
				run(TAP[what]);
			} else if (what === 'crouch') {
				setCrouch(!crouching);
			} else if (what === 'more') {
				layer.classList.toggle('touch--more');
			} else if (what === 'back') {
				for (const type of ['keydown', 'keyup']) {
					dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
				}
			}
		} else if (now === 'menu') {
			finger.kind = 'menu';
			tapMenu(x, y, 1);
		} else if (now !== 'match') {
			return;
		} else {
			layer.classList.remove('touch--more');
			if (x < layer.offsetWidth * 0.42 && ![...fingers.values()].some(({ kind }) => kind === 'stick')) {
				finger.kind = 'stick';
				stick.classList.add('is-down');
				stick.style.left = `${x}px`;
				stick.style.top = `${y}px`;
			}
		}
		fingers.set(event.pointerId, finger);
	});
	layer.addEventListener('pointermove', (event) => {
		const finger = fingers.get(event.pointerId);
		if (!finger) {
			return;
		}
		const [x, y] = toStage(event.clientX, event.clientY);
		if (finger.kind === 'stick') {
			const [dx, dy] = [x - finger.x, y - finger.y];
			const far = Math.max(1, Math.hypot(dx, dy) / STICK);
			knob.style.translate = `${dx / far}px ${dy / far}px`;
			move(stickPosition(dx, dy));
			return;
		}
		if (finger.kind === 'look') {
			look(x - finger.x, y - finger.y);
		} else if (finger.kind === 'menu') {
			tapMenu(x, y, -1);
		}
		finger.x = x;
		finger.y = y;
	});
	for (const type of ['pointerup', 'pointercancel']) {
		layer.addEventListener(type, (event) => release(event.pointerId));
	}
	// no zooming, scrolling, text selection or "copy" bubble
	for (const type of ['touchstart', 'touchmove', 'contextmenu', 'selectstart']) {
		layer.addEventListener(type, (event) => {
			if (!event.target.closest('form')) {
				event.preventDefault();
			}
		}, { passive: false });
	}
	addEventListener('blur', () => [...fingers.keys()].forEach(release));

	const form = layer.querySelector('form');
	form.addEventListener('submit', (event) => {
		event.preventDefault();
		const command = chatCommand(form.elements.text.value, event.submitter?.value === 'team');
		if (command) {
			run(command);
		}
		form.elements.text.value = '';
		form.elements.text.blur();
		layer.classList.remove('touch--more');
	});

	const follow = () => {
		const screen = SCREENS[Module.etjsPaused ? 2 : Module._Sys_EmscriptenScreen()];
		if (screen !== now) {
			now = screen;
			[...fingers.keys()].forEach(release);
			setCrouch(false);
			layer.dataset.screen = screen;
			layer.classList.remove('touch--more');
		}
	};
	setInterval(follow, 100);
	follow();
	layer.hidden = false;
}
