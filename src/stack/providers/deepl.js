// DeepL translation provider.

import { BaseProvider, _t, combineSignal } from './base.js';
import { PROVIDER_METADATA } from './metadata.js';
import { rtFetch } from '../runtime.js';

class DeepLProvider extends BaseProvider {

  static metadata = PROVIDER_METADATA['deepl'];

  constructor(config = {}) {
    super({
      apiKey: '',
      useFreeApi: false,
      ...config,
    });
  }

  get latencyLevel() {
    return 'fast';
  }

  get requiresNetwork() {
    return true;
  }

  get supportsStreaming() {
    return false;
  }

  // Free-tier keys end in ":fx" and use a different host. Treat either explicit
  // useFreeApi flag or the :fx suffix as free.
  get baseUrl() {
    const isFreeKey = this.config.apiKey?.endsWith(':fx');
    const useFree = this.config.useFreeApi || isFreeKey;

    return useFree
      ? 'https://api-free.deepl.com/v2'
      : 'https://api.deepl.com/v2';
  }

  // Codes: https://developers.deepl.com/docs/getting-started/supported-languages
  _convertLangCode(code, isTarget = false) {
    const mapping = {
      'auto': null,
      // Only a target says which Chinese, English or Portuguese.
      'zh': 'ZH',
      'zh-TW': isTarget ? 'ZH-HANT' : 'ZH',
      'en': isTarget ? 'EN-US' : 'EN',
      'pt': isTarget ? 'PT-BR' : 'PT',
      'no': 'NB',
      'ku': 'KMR',
      'jw': 'JV',
      'af': 'AF', 'sq': 'SQ', 'ar': 'AR', 'hy': 'HY', 'as': 'AS', 'ay': 'AY', 'az': 'AZ',
      'eu': 'EU', 'be': 'BE', 'bn': 'BN', 'bho': 'BHO', 'bs': 'BS', 'bg': 'BG', 'ca': 'CA',
      'ceb': 'CEB', 'hr': 'HR', 'cs': 'CS', 'da': 'DA', 'nl': 'NL', 'eo': 'EO', 'et': 'ET',
      'tl': 'TL', 'fi': 'FI', 'fr': 'FR', 'gl': 'GL', 'ka': 'KA', 'de': 'DE', 'el': 'EL',
      'gn': 'GN', 'gu': 'GU', 'ht': 'HT', 'ha': 'HA', 'he': 'HE', 'hi': 'HI', 'hu': 'HU',
      'is': 'IS', 'ig': 'IG', 'id': 'ID', 'ga': 'GA', 'it': 'IT', 'ja': 'JA', 'kk': 'KK',
      'gom': 'GOM', 'ko': 'KO', 'ckb': 'CKB', 'ky': 'KY', 'la': 'LA', 'lv': 'LV', 'ln': 'LN',
      'lt': 'LT', 'lb': 'LB', 'mk': 'MK', 'mai': 'MAI', 'mg': 'MG', 'ms': 'MS', 'ml': 'ML',
      'mt': 'MT', 'mi': 'MI', 'mr': 'MR', 'mn': 'MN', 'my': 'MY', 'ne': 'NE', 'om': 'OM',
      'ps': 'PS', 'fa': 'FA', 'pl': 'PL', 'pa': 'PA', 'qu': 'QU', 'ro': 'RO', 'ru': 'RU',
      'sa': 'SA', 'sr': 'SR', 'st': 'ST', 'sk': 'SK', 'sl': 'SL', 'es': 'ES', 'su': 'SU',
      'sw': 'SW', 'sv': 'SV', 'tg': 'TG', 'ta': 'TA', 'tt': 'TT', 'te': 'TE', 'th': 'TH',
      'ts': 'TS', 'tr': 'TR', 'tk': 'TK', 'uk': 'UK', 'ur': 'UR', 'uz': 'UZ', 'vi': 'VI',
      'cy': 'CY', 'xh': 'XH', 'yi': 'YI', 'zu': 'ZU',
    };

    // Unmapped returns null; the caller reports "unsupported language".
    return mapping[code] ?? null;
  }

  async translate(text, sourceLang = 'auto', targetLang = 'zh', options = {}) {
    if (!text?.trim()) {
      return { success: false, error: _t('providerError.emptyText', '文本为空') };
    }

    if (!this.config.apiKey) {
      return { success: false, error: _t('providerError.notConfigured', '未配置 API Key') };
    }

    // Reject unsupported languages before spending a request; not a failure.
    const targetCode = this._convertLangCode(targetLang, true);
    if (!targetCode) {
      return { success: false, error: _t('providerError.unsupportedTargetLang', '所选目标语言不受支持'), skipFailureCount: true };
    }
    let sourceCode = null;
    if (sourceLang !== 'auto') {
      sourceCode = this._convertLangCode(sourceLang, false);
      if (!sourceCode) {
        return { success: false, error: _t('providerError.unsupportedSourceLang', '所选源语言不受支持'), skipFailureCount: true };
      }
    }

    try {
      const params = new URLSearchParams();
      params.append('text', text);
      params.append('target_lang', targetCode);

      // Omit source_lang for auto-detect
      if (sourceCode) {
        params.append('source_lang', sourceCode);
      }

      const response = await rtFetch(`${this.baseUrl}/translate`, {
        method: 'POST',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.config.apiKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
        signal: combineSignal(options.signal, 15000),
      });

      if (response.status === 403) {
        return { success: false, error: _t('providerError.keyInvalidExpired', 'API Key 无效或已过期') };
      }

      // DeepL-specific: 456 = quota exhausted (unique to their API)
      if (response.status === 456) {
        return { success: false, error: _t('providerError.quotaExhausted', '配额已用完') };
      }

      if (!response.ok) {
        const errorText = await response.text();
        return { success: false, error: _t('providerError.providerErrorStatus', `DeepL 错误: ${response.status}`, { provider: 'DeepL', status: response.status }) + ` - ${errorText}` };
      }

      const data = await response.json();
      const translatedText = data.translations?.[0]?.text;

      if (!translatedText) {
        return { success: false, error: _t('providerError.noResult', '翻译结果为空') };
      }

      return {
        success: true,
        text: translatedText,
        detectedLang: data.translations?.[0]?.detected_source_language,
      };
    } catch (error) {
      this._lastError = error;

      // AbortSignal.timeout() rejects with a TimeoutError, not AbortError.
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        return { success: false, error: _t('providerError.timeout', '请求超时') };
      }

      return {
        success: false,
        error: error.message || _t('providerError.unknownError', '未知错误'),
      };
    }
  }

  async testConnection() {
    if (!this.config.apiKey) {
      return { success: false, message: _t('providerError.notConfigured', '未配置 API Key') };
    }

    try {
      // /usage: the cheapest endpoint, with quota info.
      const response = await rtFetch(`${this.baseUrl}/usage`, {
        method: 'GET',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.config.apiKey}`,
        },
        signal: AbortSignal.timeout(10000),
      });

      if (response.status === 403) {
        return { success: false, message: _t('providerError.keyInvalid', 'API Key 无效') };
      }

      if (!response.ok) {
        return { success: false, message: _t('providerError.connectFailedStatus', `连接失败: ${response.status}`, { status: response.status }) };
      }

      const data = await response.json();
      const used = data.character_count || 0;
      const limit = data.character_limit || 0;
      const remaining = limit - used;

      return {
        success: true,
        message: `${_t('providerError.connectSuccess', '连接成功')} (${remaining.toLocaleString()} / ${limit.toLocaleString()})`,
        usage: { used, limit, remaining },
      };
    } catch (error) {
      return {
        success: false,
        message: error.message || _t('providerError.connectFailed', '连接失败'),
      };
    }
  }

  async getUsage() {
    if (!this.config.apiKey) return null;

    try {
      const response = await rtFetch(`${this.baseUrl}/usage`, {
        method: 'GET',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.config.apiKey}`,
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) return null;

      const data = await response.json();
      return {
        used: data.character_count || 0,
        limit: data.character_limit || 0,
        remaining: (data.character_limit || 0) - (data.character_count || 0),
      };
    } catch {
      return null;
    }
  }

  async getSupportedLanguages() {
    if (!this.config.apiKey) return [];

    try {
      const response = await rtFetch(`${this.baseUrl}/languages`, {
        method: 'GET',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.config.apiKey}`,
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) return [];

      const data = await response.json();
      return data.map(lang => ({
        code: lang.language,
        name: lang.name,
        supportsFormality: lang.supports_formality || false,
      }));
    } catch {
      return [];
    }
  }
}

export default DeepLProvider;
