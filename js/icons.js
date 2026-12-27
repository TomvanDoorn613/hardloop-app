// Kleine lijniconen (24x24), in de kleur van de tekst eromheen.
const PATHS = {
  watch: '<rect x="6" y="6.5" width="12" height="11" rx="3"/><path d="M8.5 6.5l.7-4h5.6l.7 4M8.5 17.5l.7 4h5.6l.7-4M12 9.8V12l1.6 1"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4"/><path d="M20 3v4.5h-4.5"/>',
  adjust: '<path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.6"/><circle cx="8" cy="16" r="2.6"/>',
  note: '<path d="M5 19l1-4L16.5 4.5l3 3L9 18z"/>',
  trash: '<path d="M4 6.5h16M9 6.5V4h6v2.5M6 6.5l1 14h10l1-14"/>',
};

export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}
