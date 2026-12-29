// A stand-in for electron/security/os-crypt.js: base64 for ciphertext, so
// plaintext never shows on "disk". `state` turns the failure modes on.

export function makeFakeCrypt(state = {}) {
  return {
    available: async () => state.available !== false,
    encrypt: async (text) => {
      await state.beforeEncrypt?.(text);
      return Buffer.from('ENC:' + Buffer.from(text, 'utf8').toString('base64'));
    },
    decrypt: async (buf) => {
      if (state.temporary) throw Object.assign(new Error('temporarily unavailable'), { code: 'CRYPT_TEMPORARY' });
      const s = buf.toString();
      if (!s.startsWith('ENC:')) throw new Error('bad ciphertext');
      return Buffer.from(s.slice(4), 'base64').toString('utf8');
    },
  };
}
