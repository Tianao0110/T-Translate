// @vitest-environment node
// The wrapper over Electron's async safeStorage: "available" has to be proven,
// and "not right now" must be told apart from "damaged".

import { describe, it, expect, vi } from 'vitest';
import { createOsCrypt, TEMPORARY } from '../../../electron/security/os-crypt.js';

function fakeSafeStorage(overrides = {}) {
  return {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s) => Buffer.from('v10' + Buffer.from(s, 'utf8').toString('base64'))),
    decryptStringAsync: vi.fn(async (b) => ({ shouldReEncrypt: false, result: Buffer.from(b.toString().slice(3), 'base64').toString('utf8') })),
    ...overrides,
  };
}

describe('os-crypt', () => {
  it('round-trips text and checks availability once', async () => {
    const safeStorage = fakeSafeStorage();
    const crypt = createOsCrypt({ safeStorage });
    expect(await Promise.all([crypt.available(), crypt.available()])).toEqual([true, true]);
    expect(await crypt.available()).toBe(true);
    expect(safeStorage.isAsyncEncryptionAvailable).toHaveBeenCalledTimes(1);
    expect(await crypt.decrypt(await crypt.encrypt('历史'))).toBe('历史');
  });

  it('is not available when encryption leaves the text readable or cannot be undone', async () => {
    const plain = createOsCrypt({ safeStorage: fakeSafeStorage({ encryptStringAsync: async (s) => Buffer.from(s) }) });
    expect(await plain.available()).toBe(false);
    const broken = createOsCrypt({ safeStorage: fakeSafeStorage({ encryptStringAsync: async () => { throw new Error('no key'); } }) });
    expect(await broken.available()).toBe(false);
  });

  it('asks again after a failed check', async () => {
    const safeStorage = fakeSafeStorage();
    safeStorage.isAsyncEncryptionAvailable.mockResolvedValueOnce(false);
    const crypt = createOsCrypt({ safeStorage });
    expect(await crypt.available()).toBe(false);
    expect(await crypt.available()).toBe(true);
  });

  it('marks only a temporary failure as temporary', async () => {
    const failing = (message) => createOsCrypt({ safeStorage: fakeSafeStorage({ decryptStringAsync: async () => { throw new Error(message); } }) });
    await expect(failing('safeStorage.decryptStringAsync is temporarily unavailable. Please try again.').decrypt(Buffer.from('x')))
      .rejects.toMatchObject({ code: TEMPORARY });
    const damaged = await failing('Error while decrypting the ciphertext').decrypt(Buffer.from('x')).catch((e) => e);
    expect(damaged.code).toBeUndefined();
  });
});
