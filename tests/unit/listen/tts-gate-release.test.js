// @vitest-environment node
// The mute gate is reported by the page that plays; a page that crashes,
// reloads or closes mid-sentence must not leave listen mode muted.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const IPC = path.resolve(__dirname, '../../../electron/ipc');

function fakeModule(id, exports) {
  const file = require.resolve(id, { paths: [IPC] });
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const listeners = new Map();
const playing = new Set();
const manager = {
  setTtsPlaying: (id, on) => (on ? playing.add(id) : playing.delete(id)),
  configureTranslation: () => {},
};
let channel;

beforeAll(() => {
  fakeModule('electron', {
    ipcMain: { handle: () => {}, on: (name, fn) => listeners.set(name, fn) },
    shell: {},
    app: { getPath: () => path.join(os.tmpdir(), 'tt-unit-tests'), getVersion: () => '0.0.0', isPackaged: false },
  });
  fakeModule('../listen/audio-engine-manager', manager);
  fakeModule('../listen/win-audio-capture', {});
  fakeModule('../listen/audio-pack-manager', {});
  fakeModule('../tts/tts-pack-manager', {});
  const register = require(path.join(IPC, 'audio-engine.js'));
  register({ getMainWindow: () => null });
  channel = require('../../../electron/shared/channels').CHANNELS.AUDIO_ENGINE.TTS_PLAYING;
});

beforeEach(() => playing.clear());

let nextId = 1;
const makeSender = () => Object.assign(new EventEmitter(), { id: nextId++ });
const report = (sender, on) => listeners.get(channel)({ sender }, { on });

describe('mute gate and pages that go away', () => {
  it.each(['render-process-gone', 'did-navigate', 'destroyed'])('%s releases the gate', (event) => {
    const sender = makeSender();
    report(sender, true);
    expect(playing.has(sender.id)).toBe(true);

    sender.emit(event);
    expect(playing.size).toBe(0);
  });

  it('leaves another window that is still speaking alone', () => {
    const gone = makeSender();
    const speaking = makeSender();
    report(gone, true);
    report(speaking, true);

    gone.emit('render-process-gone');
    expect([...playing]).toEqual([speaking.id]);
  });

  it('listens once per page, and again works after a reload', () => {
    const sender = makeSender();
    for (let i = 0; i < 20; i += 1) {
      report(sender, true);
      report(sender, false);
    }
    expect(sender.listenerCount('render-process-gone')).toBe(1);

    sender.emit('render-process-gone');
    report(sender, true);
    sender.emit('render-process-gone');
    expect(playing.size).toBe(0);
  });
});
