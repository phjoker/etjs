// Landing page.

import { setupAmbience } from './ambience.js';
import { setupReports } from './report-problem.js';

setupAmbience(document.getElementById('site-sound'));
setupReports({ page: 'home' });

// Narrow windows: the links of the top bar fold into a menu.
const menuButton = document.getElementById('menu-button');
const bar = menuButton.closest('nav');
function showMenu(open) {
	bar.classList.toggle('nav--open', open);
	menuButton.setAttribute('aria-expanded', String(open));
}
menuButton.addEventListener('click', () => showMenu(!bar.classList.contains('nav--open')));
document.getElementById('menu').addEventListener('click', ({ target }) => target.closest('a') && showMenu(false));
addEventListener('click', ({ target }) => bar.contains(target) || showMenu(false));
bar.addEventListener('focusout', ({ relatedTarget }) => relatedTarget && !bar.contains(relatedTarget) && showMenu(false));
bar.addEventListener('keydown', ({ key }) => {
	if (key === 'Escape' && bar.classList.contains('nav--open')) {
		showMenu(false);
		menuButton.focus();
	}
});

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
