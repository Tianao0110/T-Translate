// Where the text frontend reads its tables: the base pack's frontend/ folder,
// set once per process by createFrontend before any table module loads.

const fs = require('fs');
const path = require('path');

let root = null;

function setDataDir(dir) {
  if (root && root !== dir) throw new Error('gsv frontend data dir already set');
  root = dir;
}

function dataFile(...parts) {
  if (!root) throw new Error('gsv frontend data dir not set');
  return path.join(root, ...parts);
}

const readJson = (...parts) => JSON.parse(fs.readFileSync(dataFile(...parts), 'utf8'));

module.exports = { setDataDir, dataFile, readJson };
