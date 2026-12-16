// The engine talks UDP. In a room, packets travel over WebRTC or to a worker
// instead: every player gets a made-up address, and Emscripten's socket layer
// hands us the packets for it.

export const HOST_ADDRESS = '10.1.0.1';
export const PORT = 27960;
/** Address of player n (0 = the host's own game). */
export const playerAddress = (n) => `10.1.1.${n + 1}`;

/**
 * Take over an engine's UDP socket.
 * @param {object} Module the engine
 * @param {(address: string, bytes: Uint8Array) => void} send
 * @returns {(address: string, bytes: Uint8Array) => void} call it with incoming packets
 */
export function connectSocket(Module, send) {
	const ops = Module.SOCKFS.websocket_sock_ops;
	let socket = null;
	ops.bind = (sock, address, port) => {
		sock.saddr = address;
		sock.sport = port;
		socket = sock;
	};
	ops.createPeer = (sock, addr, port) => {
		socket = sock;
		const deliver = (data) => send(addr, new Uint8Array(data));
		const peer = {
			addr,
			port,
			msg_send_queue: { push: deliver, shift: () => undefined },
			socket: { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, readyState: 1, send: deliver, close() {} },
		};
		ops.addPeer(sock, peer);
		return peer;
	};
	return (address, bytes) => {
		socket?.recv_queue.push({ addr: address, port: PORT, data: bytes });
	};
}
