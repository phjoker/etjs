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

function add(a, b) {
	if (!a) {
		return b;
	}
	if (!b) {
		return a;
	}
	if (a[0] === b[0] && a[1] !== b[1]) {
		return null;
	}
	const slope = a[0] === b[0]
		? mod(3n * a[0] * a[0] * invert(2n * a[1]))
		: mod((b[1] - a[1]) * invert(b[0] - a[0]));
	const x = mod(slope * slope - a[0] - b[0]);
	return [x, mod(slope * (a[0] - x) - a[1])];
}

function multiply(point, k) {
	let result = null;
	for (let base = point; k; k >>= 1n, base = add(base, base)) {
		if (k & 1n) {
			result = add(result, base);
		}
	}
	return result;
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

/** The secret number and x-only public key of a 32-byte key. */
function keys(secret) {
	const d = toNumber(secret);
	if (d === 0n || d >= N) {
		throw new Error('bad key');
	}
	const point = multiply(G, d);
	return { d: point[1] & 1n ? N - d : d, publicKey: toBytes(point[0]) };
}

export const publicKey = (secret) => keys(secret).publicKey;

/** Sign a 32-byte hash. */
export async function sign(hash, secret, random = crypto.getRandomValues(new Uint8Array(32))) {
	const { d, publicKey: pub } = keys(secret);
	const mask = await taggedHash('BIP0340/aux', random);
	const masked = toBytes(d).map((byte, i) => byte ^ mask[i]);
	const k = mod(toNumber(await taggedHash('BIP0340/nonce', masked, pub, hash)), N);
	const r = multiply(G, k);
	const nonce = r[1] & 1n ? N - k : k;
	const rx = toBytes(r[0]);
	const e = mod(toNumber(await taggedHash('BIP0340/challenge', rx, pub, hash)), N);
	return concat(rx, toBytes(mod(nonce + e * d, N)));
}
