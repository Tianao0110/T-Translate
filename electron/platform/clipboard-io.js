// Clipboard access beyond plain text: list formats, hold the content in
// memory, put it back, write an image. Consumers: selection/clipboard-capture.js
// and screenshot/pin-windows.js. Pitfalls: docs/design/selection.md §3.

const TEXT = 'text/plain';
const PNG = 'image/png';

// What a snapshot can put back, all in one write.
const RESTORABLE = [TEXT, 'text/html', 'text/rtf', PNG];

const FILE_FORMAT_HINTS = ['FileNameW', 'FileContents', 'CF_HDROP', 'text/uri-list'];

function hasFileFormat(formats) {
  return (formats || []).some((f) => FILE_FORMAT_HINTS.some((h) => f.includes(h)));
}

function createClipboardIO({ clipboard, ClipboardItem }) {
  async function formats() {
    const [item] = await clipboard.read();
    return item ? [...item.types] : [];
  }

  // { formats, content }: content maps each restorable type to its bytes,
  // read here and now. Rejects when the clipboard lists content it does not
  // hand over; the caller must then leave the clipboard alone.
  async function snapshot() {
    const [item] = await clipboard.read();
    const types = item ? [...item.types] : [];
    const content = {};
    const listed = RESTORABLE.filter((type) => types.includes(type));
    for (const type of listed) {
      const blob = await item.getType(type);
      if (blob.size > 0) content[type] = blob;
    }
    const missing = listed.length > 0 && Object.keys(content).length === 0;
    if (missing || (listed.includes(PNG) && !content[PNG])) {
      throw new Error('the clipboard content could not be read');
    }
    return { formats: types, content };
  }

  async function restore({ content }) {
    if (Object.keys(content).length === 0) {
      await clipboard.clear();
      return;
    }
    await clipboard.write([new ClipboardItem(content)]);
  }

  async function writeImage(image) {
    await clipboard.write([new ClipboardItem({ [PNG]: new Blob([image.toPNG()], { type: PNG }) })]);
  }

  return {
    formats,
    snapshot,
    restore,
    writeImage,
    readText: () => clipboard.readText(),
    clear: () => clipboard.clear(),
  };
}

let shared = null;

// The process-wide instance on Electron's own clipboard.
function clipboardIO() {
  if (!shared) {
    const { clipboard, ClipboardItem } = require('electron');
    shared = createClipboardIO({ clipboard, ClipboardItem });
  }
  return shared;
}

module.exports = { createClipboardIO, clipboardIO, hasFileFormat, TEXT };
