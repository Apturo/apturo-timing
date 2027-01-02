// Light or dark as the device is set, before the page is drawn (every page).
(() => {
  const light = matchMedia('(prefers-color-scheme: light)');
  const follow = () => document.documentElement.classList.toggle('light', light.matches);
  follow();
  light.addEventListener('change', follow);
})();
// The menu of timing programs closes when something in it is chosen, even if that's on the same page.
addEventListener('click', (e) => { const a = e.target.closest?.('#programs-menu a'); if (a) a.parentElement.hidePopover(); });
