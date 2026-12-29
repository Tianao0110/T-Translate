// SecureVault: the main-process decryption facade the translation stack uses.
// Locks three things: the bulk provider-config walk (promoted from the old
// floating-window handler), the offline privacy gate, and audit continuity —
// in-process decryption must land in the same trail as IPC decryption, with
// bulk contexts exempt from the burst alarm (design §3.7).

import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { makeFakeCrypt } from '../../mocks/crypt.js';

const { createSecureVault } = await import('../../../electron/security/secure-vault.js');
// The same secure-audit instance the vault's own require() reaches.
const audit = createRequire(import.meta.url)('../../../electron/security/secure-audit.js');

const b64enc = (plain) => Buffer.from('ENC:' + Buffer.from(plain, 'utf8').toString('base64')).toString('base64');
const makeVault = (store) => createSecureVault({ store, crypt: makeFakeCrypt() });

function fakeStore(overrides = {}) {
  const data = {
    privacyMode: 'standard',
    settings: {
      translation: {
        providers: [{ id: 'openai', enabled: true, priority: 1 }],
        providerConfigs: {
          openai: { model: 'gpt-4o-mini', apiKey: '***encrypted***' },
        },
      },
    },
    ['__encrypted_provider_openai_apiKey']: b64enc('sk-live-123'),
    ['__encrypted_provider_deepl_apiKey']: b64enc('dk-456'),
    ...overrides,
  };
  return {
    get: (key, dflt) => (key in data ? data[key] : dflt),
    store: data,
  };
}

beforeEach(() => audit.reset());

describe('secure-vault', () => {
  it('bulk walk decrypts vault keys into configs and blanks stale placeholders', async () => {
    const vault = makeVault(fakeStore());
    const { list, configs } = await vault.bulkDecryptProviderConfigs('stack-reload');

    expect(list).toEqual([{ id: 'openai', enabled: true, priority: 1 }]);
    expect(configs.openai.apiKey).toBe('sk-live-123');
    expect(configs.openai.model).toBe('gpt-4o-mini');
    expect(configs.deepl.apiKey).toBe('dk-456');
    expect(JSON.stringify(configs)).not.toContain('***encrypted***');
  });

  it('offline mode refuses online keys — placeholder blanked, nothing decrypted', async () => {
    const vault = makeVault(fakeStore({ privacyMode: 'offline' }));
    const { configs } = await vault.bulkDecryptProviderConfigs('stack-reload');

    // Gate skipped decryption; the surviving placeholder is blanked so the
    // provider fails its key check instead of sending the literal marker.
    expect(configs.openai.apiKey).toBe('');
    expect(configs.deepl).toBeUndefined();
  });

  it('in-process decryption lands in the shared audit trail without tripping the bulk alarm', async () => {
    const store = fakeStore();
    const vault = makeVault(store);

    // A whole bulk sweep: recorded, but exempt from the burst alarm
    for (let i = 0; i < 10; i++) await vault.bulkDecryptProviderConfigs('stack-reload');
    expect(audit.checkAnomaly().isAnomaly).toBe(false);

    // Un-contexted vault decrypts count toward the alarm
    audit.reset();
    for (let i = 0; i < 14; i++) await vault.decrypt('provider_openai_apiKey');
    expect(audit.logAccess('one-more', 'unknown').isAnomaly).toBe(true);
  });

  it('single decrypt returns plaintext and respects the offline gate', async () => {
    const vault = makeVault(fakeStore());
    expect(await vault.decrypt('provider_openai_apiKey', 'stack-reload')).toBe('sk-live-123');

    const offlineVault = makeVault(fakeStore({ privacyMode: 'offline' }));
    expect(await offlineVault.decrypt('provider_openai_apiKey', 'stack-reload')).toBeNull();
  });
});
