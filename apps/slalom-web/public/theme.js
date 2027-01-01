// Light or dark as the device is set, before the page is drawn (timing.html and setup.html).
(() => {
  const light = matchMedia('(prefers-color-scheme: light)');
  const follow = () => document.documentElement.classList.toggle('light', light.matches);
  follow();
  light.addEventListener('change', follow);
})();
