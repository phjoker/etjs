// Reads single files out of a game pack (.pk3, a zip) without loading all of it.

const END = 0x06054b50;
const ENTRY = 0x02014b50;

/**
 * @param {Blob} pack
 * @param {string} name e.g. "sound/music/menu_server.wav"
 * @param {number} most refuse anything larger, in bytes
 * @returns {Promise<ArrayBuffer | null>} null when the pack doesn't have it
 */
export async function readFromPack(pack, name, most = 16 * 1024 * 1024) {
	const tail = new DataView(await pack.slice(Math.max(0, pack.size - 65_557)).arrayBuffer());
	let end = tail.byteLength - 22;
	while (end >= 0 && tail.getUint32(end, true) !== END) {
		end--;
	}
	if (end < 0) {
		return null;
	}
	const size = tail.getUint32(end + 12, true);
	const start = tail.getUint32(end + 16, true);
	const list = new DataView(await pack.slice(start, start + size).arrayBuffer());
	const text = new TextDecoder();
	for (let at = 0; at + 46 <= list.byteLength && list.getUint32(at, true) === ENTRY;) {
		const nameLength = list.getUint16(at + 28, true);
		if (nameLength === name.length && text.decode(new Uint8Array(list.buffer, at + 46, nameLength)).toLowerCase() === name) {
			const method = list.getUint16(at + 10, true);
			const packed = list.getUint32(at + 20, true);
			const header = list.getUint32(at + 42, true);
			if (list.getUint32(at + 24, true) > most || packed > most || ![0, 8].includes(method)) {
				return null;
			}
			const local = new DataView(await pack.slice(header, header + 30).arrayBuffer());
			const from = header + 30 + local.getUint16(26, true) + local.getUint16(28, true);
			const data = pack.slice(from, from + packed);
			return method === 0 ? data.arrayBuffer() : new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
		}
		at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
	}
	return null;
}
