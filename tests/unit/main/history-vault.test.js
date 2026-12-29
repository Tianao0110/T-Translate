// Encrypted history vault: DPAPI-at-rest for the translation-store persist
// blob. DI fs/crypt so the vault runs outside Electron.

import { describe, it, expect } from 'vitest';
import { createHistoryVault } from '../../../electron/security/history-vault.js';
import { makeFakeCrypt } from '../../mocks/crypt.js';

const PATH_SHIM = { basename: (p) => p.split(/[\\/]/).pop() };

function makeFakeFs() {
  const files = new Map();
  const enoent = () => {
    const err = new Error('ENOENT');
    err.code = 'ENOENT';
    return err;
  };
  return {
    files,
    writeFileSync(p, data) {
      files.set(p, Buffer.from(data));
    },
    readFileSync(p) {
      if (!files.has(p)) throw enoent();
      return files.get(p);
    },
    renameSync(from, to) {
      if (!files.has(from)) throw enoent();
      files.set(to, files.get(from));
      files.delete(from);
    },
    unlinkSync(p) {
      if (!files.has(p)) throw enoent();
      files.delete(p);
    },
    statSync(p) {
      if (!files.has(p)) throw enoent();
      return { isFile: () => true, size: files.get(p).length };
    },
  };
}

const quiet = { error: () => {}, warn: () => {}, info: () => {} };

function makeVault({ fs = makeFakeFs(), ...crypt } = {}) {
  const vault = createHistoryVault({
    filePath: 'data/translation-data.enc',
    fs,
    path: PATH_SHIM,
    crypt: makeFakeCrypt(crypt),
    logger: quiet,
  });
  return { vault, fs };
}

describe('history-vault', () => {
  it('reports available with no file before first save', async () => {
    const { vault } = makeVault();
    expect(await vault.status()).toEqual({ available: true, exists: false, fileSize: 0, unreadable: false });
  });

  it('round-trips a JSON string through encrypt/decrypt', async () => {
    const { vault } = makeVault();
    const blob = JSON.stringify({ state: { history: [{ id: '1', sourceText: '你好' }] }, version: 0 });
    expect(await vault.save(blob)).toEqual({ success: true });
    expect(await vault.load()).toBe(blob);
    const st = await vault.status();
    expect(st.exists).toBe(true);
    expect(st.fileSize).toBeGreaterThan(0);
  });

  it('stores ciphertext, not plaintext', async () => {
    const { vault, fs } = makeVault();
    await vault.save('{"secret":"史记"}');
    const onDisk = fs.files.get('data/translation-data.enc').toString();
    expect(onDisk).not.toContain('史记');
    expect(onDisk.startsWith('ENC:')).toBe(true);
  });

  it('leaves no temp file behind after save', async () => {
    const { vault, fs } = makeVault();
    await vault.save('{"a":1}');
    expect([...fs.files.keys()]).toEqual(['data/translation-data.enc']);
  });

  it('refuses to save when encryption is unavailable', async () => {
    const { vault } = makeVault({ available: false });
    expect(await vault.save('{"a":1}')).toEqual({ success: false, reason: 'unavailable' });
    expect(await vault.load()).toBeNull();
    expect((await vault.status()).available).toBe(false);
  });

  it('refuses empty or non-string payloads', async () => {
    const { vault } = makeVault();
    expect((await vault.save('')).success).toBe(false);
    expect((await vault.save(null)).success).toBe(false);
    expect((await vault.save(42)).success).toBe(false);
  });

  it('quarantines an undecryptable file and returns null', async () => {
    const fs = makeFakeFs();
    fs.files.set('data/translation-data.enc', Buffer.from('garbage-not-ciphertext'));
    const { vault } = makeVault({ fs });
    expect(await vault.load()).toBeNull();
    const names = [...fs.files.keys()];
    expect(names.some((n) => n.startsWith('data/translation-data.enc.corrupt-'))).toBe(true);
    expect(fs.files.has('data/translation-data.enc')).toBe(false);
  });

  it('load returns null when no file exists', async () => {
    const { vault } = makeVault();
    expect(await vault.load()).toBeNull();
  });

  it('clear removes the file and treats absence as success', async () => {
    const { vault, fs } = makeVault();
    await vault.save('{"a":1}');
    expect(await vault.clear()).toEqual({ success: true });
    expect(fs.files.size).toBe(0);
    expect(await vault.clear()).toEqual({ success: true });
  });

  describe('file present but unreadable', () => {
    const FILE = 'data/translation-data.enc';

    // Another program holds the file: the first `times` reads throw.
    async function lockedFs(times = Infinity) {
      const fs = makeFakeFs();
      await makeVault({ fs }).vault.save('{"history":"old"}');
      const read = fs.readFileSync;
      let left = times;
      fs.readFileSync = (p) => {
        if (left > 0) {
          left -= 1;
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return read(p);
      };
      return fs;
    }

    it('refuses to save over it', async () => {
      const fs = await lockedFs();
      const before = fs.files.get(FILE);
      const { vault } = makeVault({ fs });

      expect(await vault.load()).toBeNull();
      expect((await vault.status()).unreadable).toBe(true);
      expect(await vault.save('{"history":"empty"}')).toEqual({ success: false, reason: 'unreadable' });
      expect(fs.files.get(FILE)).toBe(before);
    });

    it('retries until the file is free, then saves normally', async () => {
      const { vault } = makeVault({ fs: await lockedFs(3) });

      expect(await vault.loadWithRetry({ attempts: 5, delayMs: 1 })).toBe('{"history":"old"}');
      expect((await vault.status()).unreadable).toBe(false);
      expect(await vault.save('{"history":"new"}')).toEqual({ success: true });
    });

    it('gives up after the last attempt and still protects the file', async () => {
      const { vault } = makeVault({ fs: await lockedFs() });

      expect(await vault.loadWithRetry({ attempts: 3, delayMs: 1 })).toBeNull();
      expect((await vault.save('{"a":1}')).reason).toBe('unreadable');
    });

    it('saves again once the unreadable file is gone', async () => {
      const fs = await lockedFs();
      const { vault } = makeVault({ fs });
      await vault.load();
      fs.files.delete(FILE);

      expect(await vault.save('{"a":1}')).toEqual({ success: true });
    });

    it('protects an undecryptable file that could not be quarantined', async () => {
      const fs = makeFakeFs();
      fs.files.set(FILE, Buffer.from('garbage-not-ciphertext'));
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (from === FILE) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        rename(from, to);
      };
      const { vault } = makeVault({ fs });

      expect(await vault.load()).toBeNull();
      expect((await vault.save('{"a":1}')).reason).toBe('unreadable');
      expect(fs.files.get(FILE).toString()).toBe('garbage-not-ciphertext');
    });

    it('keeps a file that cannot be decrypted right now, and refuses to save over it', async () => {
      const fs = makeFakeFs();
      await makeVault({ fs }).vault.save('{"history":"old"}');
      const before = fs.files.get(FILE);
      const { vault } = makeVault({ fs, temporary: true });

      expect(await vault.loadWithRetry({ attempts: 2, delayMs: 1 })).toBeNull();
      expect((await vault.save('{"a":1}')).reason).toBe('unreadable');
      expect([...fs.files]).toEqual([[FILE, before]]);
    });

    it('reports an encrypted file as unreadable while encryption is off', async () => {
      const fs = makeFakeFs();
      await makeVault({ fs }).vault.save('{"history":"old"}');
      const { vault } = makeVault({ fs, available: false });

      expect(await vault.load()).toBeNull();
      expect(await vault.status()).toMatchObject({ available: false, exists: true, unreadable: true });
    });
  });

  describe('one at a time', () => {
    // The first encrypt takes longer than everything asked for after it.
    const slowFirst = () => {
      let first = true;
      return async () => {
        if (!first) return;
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 20));
      };
    };

    it('the last save wins, however long the one before it takes', async () => {
      const { vault } = makeVault({ beforeEncrypt: slowFirst() });
      await Promise.all([vault.save('{"n":1}'), vault.save('{"n":2}')]);
      expect(await vault.load()).toBe('{"n":2}');
    });

    it('a slow save never brings the history back after a clear', async () => {
      const { vault, fs } = makeVault({ beforeEncrypt: slowFirst() });
      await Promise.all([vault.save('{"n":1}'), vault.clear()]);
      expect(fs.files.size).toBe(0);
    });
  });
});
