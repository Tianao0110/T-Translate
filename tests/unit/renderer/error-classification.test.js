import { describe, it, expect } from 'vitest';
import { detectErrorType, getShortErrorMessage, ERROR_TYPES } from '../../../src/core/error-handler.js';
import i18n from '../../../src/i18n.js';

// Provider-layer strings were migrated to i18n (both languages). detectErrorType
// must keep classifying them from EITHER locale, or the English UI loses the
// error-to-guidance mapping. These lock the ERROR_PATTERNS keywords in place.
describe('detectErrorType — bilingual provider messages', () => {
  const cases = [
    // [input, expectedType]
    ['未配置 API Key', ERROR_TYPES.API_KEY],
    ['API Key not configured', ERROR_TYPES.API_KEY],
    ['App ID or secret key not configured', ERROR_TYPES.API_KEY],
    ['API Key 无效', ERROR_TYPES.API_KEY],
    ['Invalid API Key', ERROR_TYPES.API_KEY],
    ['API Key invalid or expired', ERROR_TYPES.API_KEY],

    ['连接失败', ERROR_TYPES.NETWORK],
    ['Connection failed', ERROR_TYPES.NETWORK],
    ['无法连接，请检查网络或尝试其他服务器', ERROR_TYPES.NETWORK],
    ['Cannot connect — check your network or try another server', ERROR_TYPES.NETWORK],

    ['请求超时', ERROR_TYPES.TIMEOUT],
    ['Request timeout', ERROR_TYPES.TIMEOUT],

    ['配额已用完', ERROR_TYPES.API_QUOTA],
    ['Quota exhausted', ERROR_TYPES.API_QUOTA],

    ['没有可用的翻译源', ERROR_TYPES.PROVIDER],
    ['所有翻译源均失败', ERROR_TYPES.PROVIDER],
    ['All translation providers failed', ERROR_TYPES.PROVIDER],
  ];

  for (const [input, expected] of cases) {
    it(`classifies "${input}" as ${expected}`, () => {
      expect(detectErrorType(input)).toBe(expected);
    });
  }
});

describe('getShortErrorMessage', () => {
  const sep = () => (i18n.language?.startsWith('zh') ? '：' : ': ');
  const short = (type) => `${i18n.t(`errors.${type}.title`)}${sep()}`;
  const generic = () => short('unknown') + i18n.t('errors.unknown.message');

  it('shows the raw text of an unknown error', () => {
    expect(getShortErrorMessage('  model file is corrupted ')).toBe(`${short('unknown')}model file is corrupted`);
    expect(getShortErrorMessage(new Error('disk full'))).toBe(`${short('unknown')}disk full`);
  });

  it('cuts a long raw text at 160 characters', () => {
    expect(getShortErrorMessage('x'.repeat(160))).toBe(short('unknown') + 'x'.repeat(160));
    expect(getShortErrorMessage('x'.repeat(161))).toBe(`${short('unknown')}${'x'.repeat(159)}…`);
  });

  for (const input of ['', '   ', undefined, null, {}]) {
    it(`keeps the generic wording for ${JSON.stringify(input)}`, () => {
      expect(getShortErrorMessage(input)).toBe(generic());
    });
  }

  it('leaves a known type unchanged', () => {
    expect(getShortErrorMessage('请求超时')).toBe(short('timeout') + i18n.t('errors.timeout.message'));
  });
});
