// How many pixels to draw. A steady frame rate matters more in this game than
// a sharper picture, and the browser scales the picture to the window.

import { isTouch, stageSize } from './stage.js';

const FULL_HD = 1920 * 1080;
const QHD = 2560 * 1440;
const UHD = 3840 * 2160;
const HD = 1280 * 720;
const PHONE = 1600 * 900;

export const PICTURES = [
	{ id: 'auto', name: 'Automatic' },
	{ id: 'sharp', name: 'Sharpest' },
	{ id: 'fast', name: 'Fastest' },
];

/** What draws the game: a graphics card, one built into the processor, or only software. */
export function describeCard(name) {
	if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)) {
		return 'software';
	}
	// "Radeon(TM) Graphics", "Vega 8": built in; "Radeon RX 6600": a card. Arc is fast enough either way.
	if (/intel(?!.*\barc\b)|radeon\(tm\) (graphics|vega)|\bmali\b|adreno|powervr/i.test(name)) {
		return 'built-in';
	}
	return 'card';
}

let card = null;
let cardName = '';
/** What the browser calls the graphics card. */
export function graphicsName() {
	graphicsCard();
	return cardName;
}

export function graphicsCard() {
	if (!card) {
		const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
		const info = gl?.getExtension('WEBGL_debug_renderer_info');
		cardName = gl ? String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)) : 'none';
		card = gl ? describeCard(cardName) : 'none';
		gl?.getExtension('WEBGL_lose_context')?.loseContext();
	}
	return card;
}

/** Width and height for a picture of at most `most` pixels, in the shape of the window. */
export function fitPixels(width, height, most) {
	const scale = Math.min(1, Math.sqrt(most / (width * height)));
	return [Math.max(640, Math.floor(width * scale)), Math.max(480, Math.floor(height * scale))];
}

/** The size the engine should draw at, in this window. */
export function renderSize(picture = 'auto') {
	const automatic = isTouch ? PHONE : graphicsCard() === 'card' ? QHD : graphicsCard() === 'built-in' ? FULL_HD : HD;
	const most = { sharp: UHD, fast: HD }[picture] ?? automatic;
	const ratio = devicePixelRatio || 1;
	const [width, height] = stageSize();
	return fitPixels(Math.floor(width * ratio), Math.floor(height * ratio), most);
}

/** Laptops have two graphics cards: ask for the fast one. The game covers the page, so no transparency either. */
export function preferFastCard(canvas) {
	const { getContext } = HTMLCanvasElement.prototype;
	canvas.getContext = function (type, attributes) {
		return getContext.call(this, type, { ...attributes, alpha: false, antialias: false, powerPreference: 'high-performance' });
	};
}
