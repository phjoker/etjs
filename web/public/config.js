// Where this copy of the site finds its services. The etjs server and
// scripts/pages-site.mjs replace this file to change them.
export const config = {
	// etjs server with the server list, the download proxy and the gateway,
	// e.g. "https://relay.example.org"; "" = the server this page comes from;
	// null = there is none: only rooms (see rooms/) can be played
	relay: '',
	// the original game packs (etmain/pak0.pk3 ...) for players of a server that
	// has none itself: must allow cross-origin requests
	gameFiles: 'https://mirror.etlegacy.com/',
	// the public key of whoever gets the problem reports of this site
	// (scripts/problem-reports.mjs --new-key); '' = no "Report a problem"
	reportsTo: 'BNkvx9UfwJaW68w1ZJ9jNBgfWdTfkdecTn8nDFE3SvFCS/GAqqjpA61rfG8orzwBkRfRz08yzq7KMIs2JINq/rM=',
	rooms: {
		// free public Nostr relays: pass encrypted connection details between the
		// players of a room, one working relay is enough
		relays: [
			'wss://nos.lol',
			'wss://relay.primal.net',
			'wss://nostr.mom',
			'wss://relay.snort.social',
			'wss://nostr.data.haus',
			'wss://nostr.bitcoiner.social',
		],
		// WebRTC: tell players their public address. Players behind strict
		// networks also need a TURN server, which nobody offers for free without
		// an account: { urls: 'turn:...', username: '...', credential: '...' }
		iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }],
	},
};
