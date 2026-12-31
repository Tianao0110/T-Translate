// What is taken out of a text before a model reads it. service.js runs every
// request through here, document/document-parser.js every paragraph it opens.
// What stays and why: docs/design/stack.md §2.

// ===== Characters that carry text nobody sees =====
// Unicode tags, runs of variation selectors, zero-width fillers, direction
// overrides.

// A subdivision flag is the one real use of tag characters.
const TAGS = /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,6}\u{E007F})|[\u{E0000}-\u{E007F}]/gu;
const SELECTOR_RUN = /[\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]{2,}/gu;
const FILLERS = /[\u{180E}\u{202D}\u{202E}\u{2060}-\u{2064}\u{206A}-\u{206F}\u{FEFF}\u{FFF9}-\u{FFFB}]/gu;
// Thai, Lao, Myanmar and Khmer mark word ends with it.
const ZERO_WIDTH_SPACE = /(?<![\u{0E00}-\u{0EFF}\u{1000}-\u{109F}\u{1780}-\u{17FF}])\u{200B}/gu;

export function stripInvisible(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(TAGS, (_, flag) => flag || '')
    .replace(SELECTOR_RUN, '')
    .replace(FILLERS, '')
    .replace(ZERO_WIDTH_SPACE, '');
}

// ===== Turn markers =====
// "<|im_end|>" and its like, which a server may read as the end of the turn.
// Translations keep them as protected text (config/filters.js model_marker);
// in a chat they are spaced out.
const TURN_MARKER = /<([|｜])([^|｜<>\n]{1,40})([|｜])>/gu;

const cleanText = (text) => stripInvisible(text).replace(TURN_MARKER, '< $1$2$3 >');

// Chat messages with their texts cleaned; images pass through.
export function cleanMessages(messages) {
  return messages.map((message) => {
    if (typeof message.content === 'string') return { ...message, content: cleanText(message.content) };
    if (!Array.isArray(message.content)) return message;
    return { ...message, content: message.content.map((part) => (typeof part?.text === 'string' ? { ...part, text: cleanText(part.text) } : part)) };
  });
}
