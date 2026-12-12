// Values that reach the engine command line. Kept free of the engine so they can be tested.

const MAX_NAME_LENGTH = 35;

/**
 * The engine turns its arguments into console commands: '+' starts a new
 * command (even inside quotes) and ';' separates commands. Anything that ends
 * up on the command line must not contain them.
 */
const UNSAFE_ARG_CHARS = /[+;"\\\u0000-\u001f\u007f]/g;

/** A player name that is safe on the engine command line, or '' if nothing is left. */
export function sanitizeName(name) {
	return String(name ?? '').replace(UNSAFE_ARG_CHARS, '').trim().slice(0, MAX_NAME_LENGTH);
}

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = `${OCTET}(?:\\.${OCTET}){3}`;
// DNS name whose last label starts with a letter, so "256.1.1.1" is not a name
const HOSTNAME = '(?:[a-z0-9][a-z0-9-]{0,62}\\.)*[a-z][a-z0-9-]{0,62}';
const PORT = '(?:6553[0-5]|655[0-2]\\d|65[0-4]\\d{2}|6[0-4]\\d{3}|[1-5]\\d{4}|[1-9]\\d{0,3})';
const SERVER_RE = new RegExp(`^(?:${IPV4}|${HOSTNAME})(?::${PORT})?$`, 'i');

/** True for "host" or "host:port" where host is an IPv4 address or a DNS name. */
export function isValidServerAddress(address) {
	return typeof address === 'string' && address.length <= 260 && SERVER_RE.test(address);
}

/** Server passwords accepted from invite links: they go on the engine command line. */
export function isValidPassword(value) {
	return typeof value === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(value);
}
