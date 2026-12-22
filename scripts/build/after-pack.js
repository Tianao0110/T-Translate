// electron-builder afterPack hook: drops the files of the Electron shell the
// app never loads. Design notes: docs/design/tooling.md §2.

const fs = require('fs');
const path = require('path');

// The shader compiler for WebGPU in web pages. The engines that compute on
// the GPU load the copy next to their own onnxruntime.dll.
const UNUSED = ['dxcompiler.dll', 'dxil.dll'];

module.exports = async function afterPack({ appOutDir }) {
  for (const name of UNUSED) {
    const file = path.join(appOutDir, name);
    if (!fs.existsSync(file)) throw new Error(`after-pack: ${name} is no longer in the Electron shell; update UNUSED`);
    fs.unlinkSync(file);
  }
  console.log(`  • after-pack: removed ${UNUSED.join(', ')}`);
};
