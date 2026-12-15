// Where this copy of the site finds its services. The etjs server and
// scripts/pages-site.mjs replace this file to change them.
export const config = {
	// etjs server with the server list, the download proxy and the gateway,
	// e.g. "https://relay.example.org"; "" = the server this page comes from
	relay: '',
	// the original game packs (etmain/pak0.pk3 ...) for players of a server that
	// has none itself: must allow cross-origin requests
	gameFiles: 'https://mirror.etlegacy.com/',
};
