// BIP-340 signatures (secp256k1), which Nostr relays want on every message.
// They protect nothing here: the key is made up for one visit and the content
// is encrypted separately (secret.js), so this needn't be constant-time.

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [
	0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
	0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
];

const mod = (a, m = P) => ((a % m) + m) % m;

function invert(a, m = P) {
	let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
	while (r1) {
		const q = r0 / r1;
		[r0, r1] = [r1, r0 - q * r1];
		[s0, s1] = [s1, s0 - q * s1];
	}
	return mod(s0, m);
}

// Points as [X, Y, Z] for x = X / Z², y = Y / Z³: adding them needs no division,
// which is most of the work. null is the point at infinity.
function double([x, y, z]) {
	const yy = mod(y * y);
	const s = mod(4n * x * yy);
	const m = mod(3n * x * x);
	const x3 = mod(m * m - 2n * s);
	return [x3, mod(m * (s - x3) - 8n * yy * yy), mod(2n * y * z)];
}

function add(a, b) {
	if (!a) {
		return b;
	}
	const [x1, y1, z1] = a;
	const [x2, y2, z2] = b;
	const zz1 = mod(z1 * z1);
	const zz2 = mod(z2 * z2);
	const u1 = mod(x1 * zz2);
	const s1 = mod(y1 * z2 * zz2);
	const h = mod(x2 * zz1 - u1);
	const r = mod(y2 * z1 * zz1 - s1);
	if (h === 0n) {
		return r === 0n ? double(a) : null;
	}
	const hh = mod(h * h);
	const hhh = mod(h * hh);
	const v = mod(u1 * hh);
	const x3 = mod(r * r - hhh - 2n * v);
	return [x3, mod(r * (v - x3) - s1 * hhh), mod(h * z1 * z2)];
}

const doubles = []; // G, 2G, 4G, 8G...: the same for every signature
/** k times G, for 0 < k < N. */
function multiply(k) {
	if (!doubles.length) {
		doubles.push([...G, 1n]);
		while (doubles.length < 256) {
			doubles.push(double(doubles.at(-1)));
		}
	}
	let result = null;
	for (let bit = 0; k; k >>= 1n, bit++) {
		if (k & 1n) {
			result = add(result, doubles[bit]);
		}
	}
	const inverse = invert(result[2]);
	const square = mod(inverse * inverse);
	return [mod(result[0] * square), mod(result[1] * square * inverse)];
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const toNumber = (bytes) => BigInt(`0x${toHex(bytes)}`);
const toBytes = (number) => fromHex(number.toString(16).padStart(64, '0'));

function concat(...parts) {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

async function taggedHash(tag, ...parts) {
	const name = await sha256(new TextEncoder().encode(tag));
	return sha256(concat(name, name, ...parts));
}

/** Signs with a 32-byte key. */
export function createSigner(secret) {
	const number = toNumber(secret);
	if (number === 0n || number >= N) {
		throw new Error('bad key');
	}
	const point = multiply(number);
	const d = point[1] & 1n ? N - number : number;
	const publicKey = toBytes(point[0]); // x only
	return {
		publicKey,
		/** Sign a 32-byte hash. */
		async sign(hash, random = crypto.getRandomValues(new Uint8Array(32))) {
			const mask = await taggedHash('BIP0340/aux', random);
			const masked = toBytes(d).map((byte, i) => byte ^ mask[i]);
			const k = mod(toNumber(await taggedHash('BIP0340/nonce', masked, publicKey, hash)), N);
			const r = multiply(k);
			const nonce = r[1] & 1n ? N - k : k;
			const rx = toBytes(r[0]);
			const e = mod(toNumber(await taggedHash('BIP0340/challenge', rx, publicKey, hash)), N);
			return concat(rx, toBytes(mod(nonce + e * d, N)));
		},
	};
}
