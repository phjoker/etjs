// "Report a problem": a small form on every page. What is sent, and to whom:
// rooms/problem.js and rooms/mailbox.js. Nothing leaves before "Send".

import { config } from '../config.js';
import { graphicsName } from '../graphics.js';
import { post, seal } from '../rooms/mailbox.js';
import { describeProblem, fit, withoutAddresses } from '../rooms/problem.js';
import { aboutThisComputer, listReports, readReport } from '../rooms/report.js';

const ISSUES = 'https://github.com/patryk-hd/etjs/issues';
const ENOUGH = 2; // relays that have it: the others go on in the background

// errors of this visit, in case they are about the problem
const errors = [];
const remember = (error) => {
	if (errors.length < 20) {
		errors.push(String(error?.stack ?? error).slice(0, 500));
	}
};
addEventListener('error', ({ error, message }) => remember(error ?? message));
addEventListener('unhandledrejection', ({ reason }) => remember(reason));

const element = (tag, properties = {}, ...children) => {
	const made = Object.assign(document.createElement(tag), properties);
	made.append(...children);
	return made;
};

/**
 * Connect the page's [data-report] buttons.
 * @param {object} options
 * @param {string} options.page what this page is called in the report
 * @param {() => { messages?: string[], names?: string[] }} [options.details] what the page knows when the form opens
 */
export function setupReports({ page, details = () => ({}) }) {
	const buttons = document.querySelectorAll('[data-report]');
	if (!config.reportsTo || !globalThis.crypto?.subtle || !('HTMLDialogElement' in window)) {
		buttons.forEach((button) => button.remove()); // a copy of the site without a mailbox
		return;
	}

	const what = element('textarea', { id: 'report-what', required: true, maxLength: 3000, rows: 5, placeholder: 'What did you do, and what happened then?' });
	const contact = element('input', { id: 'report-contact', type: 'text', maxLength: 200, autocomplete: 'off', placeholder: 'e.g. an email address or Discord name' });
	const withMatch = element('input', { type: 'checkbox' });
	const matchName = element('span');
	const matchRow = element('label', { className: 'report-form__match', hidden: true }, withMatch, matchName);
	const content = element('pre', { tabIndex: 0 });
	const preview = element('details', {}, element('summary', { textContent: 'See exactly what is sent' }), content);
	const status = element('p', { className: 'report-form__status' });
	status.setAttribute('role', 'status');
	const send = element('button', { type: 'submit', className: 'btn btn--small', textContent: 'Send' });
	const close = element('button', { type: 'button', className: 'btn btn--small btn--ghost', textContent: 'Cancel' });
	const fields = element('div', { className: 'report-form__fields' },
		element('p', { textContent: 'No account needed. Your report is encrypted in this browser and only the developer of etjs can read it.' }),
		element('label', { htmlFor: what.id, textContent: 'What went wrong?' }), what,
		matchRow,
		element('label', { htmlFor: contact.id, textContent: 'Want an answer? (optional)' }), contact,
		preview,
		element('p', { className: 'report-form__small', textContent: 'Soldier names, internet addresses and room links are taken out. Your browser and graphics card are in it. It travels through the public relays that also connect the rooms: they see your internet address, not what you write, and are asked to delete it after 60 days.' }));
	const form = element('form', { className: 'report-form' }, element('h2', { id: 'report-title', textContent: 'Report a problem' }), fields, status, element('div', { className: 'report-form__actions' }, send, close));
	const dialog = element('dialog', { className: 'panel report-dialog' }, form);
	dialog.setAttribute('aria-labelledby', 'report-title');
	document.body.append(dialog);

	let match = null;
	let known = {};
	let sending = false;

	const gather = async () => fit(describeProblem({
		what: what.value,
		contact: contact.value,
		page,
		about: aboutThisComputer(graphicsName()),
		messages: [...known.messages ?? [], ...errors],
		names: known.names ?? [],
		match: match && withMatch.checked ? JSON.parse(await readReport(match.id)) : null,
	}));

	let turn = 0;
	async function showContent() {
		if (preview.open) {
			const mine = ++turn;
			const text = JSON.stringify((await gather()).problem, null, 2);
			if (mine === turn) {
				content.textContent = text;
			}
		}
	}
	const refresh = () => showContent().catch((error) => {
		content.textContent = withoutAddresses(error.message);
	});
	preview.addEventListener('toggle', refresh);
	form.addEventListener('change', refresh);

	async function open() {
		if (dialog.open) {
			return;
		}
		if (document.pointerLockElement) {
			document.exitPointerLock();
		}
		known = details();
		if (!sending) {
			fields.hidden = false;
			send.hidden = false;
			send.disabled = false;
			close.textContent = 'Cancel';
			status.textContent = '';
		}
		dialog.showModal();
		what.focus();
		[match = null] = await listReports().catch(() => []);
		matchRow.hidden = !match;
		withMatch.checked = Boolean(match);
		if (match) {
			matchName.textContent = `Add the notes of my last match (${new Date(match.id).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}): how smoothly it ran for each player`;
		}
		refresh();
	}

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		if (sending || !what.value.trim()) {
			return;
		}
		sending = true;
		send.disabled = true;
		status.textContent = 'Sending…';
		try {
			const { packed } = await gather();
			const content = await seal(packed, config.reportsTo);
			const kept = await new Promise((resolve, reject) => {
				post({ address: config.reportsTo, relays: config.rooms.relays, content, onKept: (count) => count >= ENOUGH && resolve(count) })
					.then((result) => resolve(result.kept.length), reject);
			});
			if (!kept) {
				throw new Error('no relay took it');
			}
			what.value = '';
			contact.value = '';
			fields.hidden = true;
			send.hidden = true;
			close.textContent = 'Close';
			status.textContent = 'Sent. Thank you, this helps a lot!';
			close.focus();
		} catch (error) {
			console.warn('problem report:', error);
			send.disabled = false;
			status.replaceChildren('It could not be sent. Your text is still here: try again in a moment, or write a public report on ', element('a', { href: ISSUES, target: '_blank', rel: 'noopener noreferrer', textContent: 'GitHub' }), '.');
		} finally {
			sending = false;
		}
	});
	close.addEventListener('click', () => dialog.close());
	buttons.forEach((button) => button.addEventListener('click', open));
}
