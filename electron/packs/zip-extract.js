// Unpacks a zip file on disk entry by entry, streaming, so a pack of several
// hundred megabytes never sits in memory. Used by model-pack-core.js, which
// supplies the path check for entry names.
//
// Reads the central directory; stored and deflated entries, no zip64, no
// encryption (what scripts/build produces).

const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ZIP64_MARK = 0xffffffff;
const STORED = 0;
const DEFLATED = 8;

function zipError(message) {
  return Object.assign(new Error(message), { code: 'ZIP_INVALID' });
}

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) throw zipError('truncated zip');
    filled += bytesRead;
  }
  return buffer;
}

async function readCentralDirectory(handle, fileSize) {
  const tailLength = Math.min(fileSize, EOCD_SIZE + MAX_COMMENT);
  const tail = await readAt(handle, fileSize - tailLength, tailLength);
  let at = tail.length - EOCD_SIZE;
  while (at >= 0 && tail.readUInt32LE(at) !== EOCD_SIGNATURE) at--;
  if (at < 0) throw zipError('not a zip file');

  const count = tail.readUInt16LE(at + 10);
  const size = tail.readUInt32LE(at + 12);
  const offset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || size === ZIP64_MARK || offset === ZIP64_MARK) throw zipError('zip64 is not supported');

  const directory = await readAt(handle, offset, size);
  const entries = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + CENTRAL_SIZE > directory.length || directory.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
      throw zipError('damaged zip directory');
    }
    const nameLength = directory.readUInt16LE(p + 28);
    const next = p + CENTRAL_SIZE + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32);
    entries.push({
      name: directory.toString('utf8', p + CENTRAL_SIZE, p + CENTRAL_SIZE + nameLength),
      encrypted: (directory.readUInt16LE(p + 8) & 1) === 1,
      method: directory.readUInt16LE(p + 10),
      compressedSize: directory.readUInt32LE(p + 20),
      size: directory.readUInt32LE(p + 24),
      headerOffset: directory.readUInt32LE(p + 42),
    });
    p = next;
  }
  return entries;
}

/**
 * `resolveTarget(name)` answers the absolute path an entry goes to and throws
 * on one that must not be written. An aborted `signal` rejects.
 */
async function extractZip(zipPath, { fs, resolveTarget, signal }) {
  const handle = await fs.promises.open(zipPath, 'r');
  try {
    const { size: fileSize } = await handle.stat();
    const entries = await readCentralDirectory(handle, fileSize);

    // Every name is checked before the first byte is written.
    const files = entries
      .filter((entry) => !/[\\/]$/.test(entry.name))
      .map((entry) => ({ ...entry, target: resolveTarget(entry.name) }));

    for (const entry of files) {
      signal?.throwIfAborted();
      if (entry.encrypted || (entry.method !== STORED && entry.method !== DEFLATED)) {
        throw zipError(`unsupported zip entry: ${entry.name}`);
      }
      fs.mkdirSync(path.dirname(entry.target), { recursive: true });
      if (entry.compressedSize === 0) {
        fs.writeFileSync(entry.target, '');
        continue;
      }

      const header = await readAt(handle, entry.headerOffset, LOCAL_SIZE);
      if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw zipError(`damaged zip entry: ${entry.name}`);
      const start = entry.headerOffset + LOCAL_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
      const output = fs.createWriteStream(entry.target);
      await pipeline(
        fs.createReadStream(zipPath, { start, end: start + entry.compressedSize - 1 }),
        ...(entry.method === DEFLATED ? [zlib.createInflateRaw()] : []),
        output,
        { signal }
      );
      if (output.bytesWritten !== entry.size) throw zipError(`damaged zip entry: ${entry.name}`);
    }
  } finally {
    await handle.close();
  }
}

module.exports = { extractZip };
