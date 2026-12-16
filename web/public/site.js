// Addresses of this site and of its etjs server. The site can live in a
// subfolder (GitHub Pages: /etjs/) and the server on another host (config.js).

import { config } from './config.js';

/** The site's root folder. */
export const SITE = new URL('.', import.meta.url);

/** True when the etjs server is the one this page comes from. */
export const OWN_SERVER = config.relay === '';

const SERVER = config.relay ? new URL('/', config.relay) : SITE;

/** A page or file of this site: siteUrl('play/'). */
export const siteUrl = (path) => new URL(path, SITE).href;

/** An address on the etjs server: serverUrl('api/servers'). */
export const serverUrl = (path) => new URL(path, SERVER).href;

/** The gateway's WebSocket address, without a trailing slash. */
export const gatewayUrl = () => serverUrl('').replace(/^http/, 'ws').replace(/\/$/, '');
