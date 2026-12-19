// Portal forms are handled in script, but they are in the page before that
// script has started. A form sent in that moment would be an ordinary browser
// submit: the page reloads with the field values in its address, and what the
// person did is lost without a word. Until Astro hands a component over (it
// then removes the island's `ssr` attribute), its forms are not sent.
document.addEventListener('submit', event => {
  if (event.target instanceof Element && event.target.closest('astro-island[ssr]')) event.preventDefault();
}, true);
