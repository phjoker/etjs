// Landing page.

import { setupAmbience } from './ambience.js';
import { setupReports } from './report-problem.js';

setupAmbience(document.getElementById('site-sound'));
setupReports({ page: 'home' });

// Classes and maps: the chosen button says what stands below the list.
for (const picker of document.querySelectorAll('.picker')) {
	const buttons = [...picker.querySelectorAll('button')];
	const title = picker.querySelector('article h3');
	const text = picker.querySelector('article p');
	for (const button of buttons) {
		button.addEventListener('click', () => {
			for (const other of buttons) {
				other.setAttribute('aria-pressed', String(other === button));
			}
			title.textContent = button.dataset.title;
			text.textContent = button.dataset.text;
		});
	}
}
