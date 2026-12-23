// Who a guest is. The host keeps a place, and remembers who was removed, by the
// guest's id. Everybody with the room's code can read all ids, so an id alone
// proves nothing: it is the hash of a key, and only the owner of that key can
// sign an offer that the host accepts for it.

import { fromHex, sha256, toHex } from './schnorr.js';

const KIND = { name: 'ECDSA', namedCurve: 'P-256' };
const HOW = { name: 'ECDSA', hash: 'SHA-256' };
const bytes = (text) => new TextEncoder().encode(text);

const idOf = async (key) => toHex((await sha256(key)).subarray(0, 16));
/** The connection's own certificate is in the sdp: a signed offer only works for who made it. */
const offerText = (attempt, sdp) => bytes(`etjs offer\n${attempt}\n${sdp}`);

/**
 * @param {JsonWebKey} [saved] the key of an earlier visit, to be the same guest again
 */
export async function createIdentity(saved) {
	let pair = null;
	if (saved) {
		try {
			const { kty, crv, x, y, d } = saved;
			pair = {
				privateKey: await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, KIND, true, ['sign']),
				publicKey: await crypto.subtle.importKey('jwk', { kty, crv, x, y }, KIND, true, ['verify']),
			};
		} catch {
			pair = null; // damaged: a new guest
		}
	}
	pair ??= await crypto.subtle.generateKey(KIND, true, ['sign', 'verify']);
	const key = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
	const id = await idOf(key);
	return {
		id,
		/** Keep this to be the same guest after a reload. */
		saved: await crypto.subtle.exportKey('jwk', pair.privateKey),
		async signOffer(attempt, sdp) {
			const proof = new Uint8Array(await crypto.subtle.sign(HOW, pair.privateKey, offerText(attempt, sdp)));
			return { id, attempt, sdp, key: toHex(key), proof: toHex(proof) };
		},
	};
}

/** Whether an offer is well-formed and comes from the owner of its id. */
export async function isGenuineOffer({ id, attempt, sdp, key, proof } = {}) {
	if (![id, attempt, sdp, key, proof].every((value) => typeof value === 'string')
		|| !/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{16}$/.test(attempt)
		|| !/^04[0-9a-f]{128}$/.test(key) || !/^[0-9a-f]{128}$/.test(proof)) {
		return false;
	}
	const raw = fromHex(key);
	if (await idOf(raw) !== id) {
		return false;
	}
	try {
		const publicKey = await crypto.subtle.importKey('raw', raw, KIND, false, ['verify']);
		return await crypto.subtle.verify(HOW, publicKey, fromHex(proof), offerText(attempt, sdp));
	} catch {
		return false; // not a point on the curve
	}
}
