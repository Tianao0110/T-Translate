// The document "smart filter": one switch over which paragraphs are not worth
// translating. Settings page and document panel read it here; the rules
// themselves run in document-parser.js (shouldSkipSegment).

export const SMART_FILTERS = {
  skipShort: true,
  minLength: 10,
  skipNumbers: true,
  skipCode: true,
  skipTargetLang: true,
};

const SWITCHES = ['skipShort', 'skipNumbers', 'skipCode', 'skipTargetLang'];

// `saved` is settings.document. Up to v0.5.11 each rule had its own switch:
// one turned off reads as off, so nothing the user wanted translated is skipped.
export function smartFilterOn(saved) {
  if (typeof saved?.smartFilter === 'boolean') return saved.smartFilter;
  return !SWITCHES.some((key) => saved?.filters?.[key] === false);
}
