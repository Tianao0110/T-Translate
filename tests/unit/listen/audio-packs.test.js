// Audio pack list: what the settings page renders is a merge of the manifest
// with what is on disk. Same contract as the OCR list, minus the generation
// filtering (audio has no bundled base to keep compatible).

import { describe, it, expect } from 'vitest';
import { computePackList, withVoiceRequirements, markNeedsApp, ASR_TYPES, TTS_TYPES, TTS_VOICE_TYPE } from '../../../electron/shared/audio-packs.js';

const manifest = {
  packs: [
    { id: 'asr-base-sense-voice', type: 'asr-base', version: '1.0.0', size: 160816776 },
    { id: 'asr-draft-zipformer-zh-en', type: 'asr-draft', version: '1.0.0', size: 176344343 },
  ],
};

describe('computePackList', () => {
  it('marks everything not-installed on a fresh machine', () => {
    const list = computePackList([], manifest);
    expect(list.map((p) => p.status)).toEqual(['not-installed', 'not-installed']);
  });

  it('marks an installed pack installed and keeps its manifest fields', () => {
    const list = computePackList([{ id: 'asr-base-sense-voice', version: '1.0.0' }], manifest);
    const base = list.find((p) => p.id === 'asr-base-sense-voice');
    expect(base.status).toBe('installed');
    expect(base.installedVersion).toBe('1.0.0');
    expect(base.size).toBe(160816776);
  });

  it('flags an update when the manifest version is newer', () => {
    const list = computePackList([{ id: 'asr-base-sense-voice', version: '0.9.0' }], manifest);
    expect(list.find((p) => p.id === 'asr-base-sense-voice').status).toBe('update-available');
  });

  it('never flags an update when the local version is ahead', () => {
    const list = computePackList([{ id: 'asr-base-sense-voice', version: '1.1.0' }], manifest);
    expect(list.find((p) => p.id === 'asr-base-sense-voice').status).toBe('installed');
  });

  it('keeps an installed pack visible when the manifest is unreachable', () => {
    const list = computePackList([{ id: 'asr-base-sense-voice', version: '1.0.0' }], null);
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe('orphaned');
  });

  it('skips manifest entries this build does not understand', () => {
    const future = { packs: [...manifest.packs, { id: 'future-x', type: 'llm-engine', version: '1.0.0' }] };
    expect(computePackList([], future).map((p) => p.id)).not.toContain('future-x');
  });

  // One manifest, two managers: each lists only its own types, so a voice
  // pack never appears under the ASR list and the ASR packs never under TTS.
  it('a types filter keeps each domain to its own manifest entries', () => {
    const shared = { packs: [...manifest.packs, { id: 'tts-kokoro-zh-en', type: TTS_VOICE_TYPE, version: '1.0.0' }] };
    expect(computePackList([], shared, ASR_TYPES).map((p) => p.id)).toEqual([
      'asr-base-sense-voice',
      'asr-draft-zipformer-zh-en',
    ]);
    expect(computePackList([], shared, TTS_TYPES).map((p) => p.id)).toEqual(['tts-kokoro-zh-en']);
    // default = everything this build knows, voice packs included
    expect(computePackList([], shared)).toHaveLength(3);
  });
});

describe('pack types', () => {
  it('lists the high-accuracy engine under the ASR domain, never under TTS', () => {
    expect(ASR_TYPES).toContain('asr-hq');
    expect(TTS_TYPES).not.toContain('asr-hq');
    const list = computePackList([], { packs: [{ id: 'asr-hq-qwen3-0.6b', type: 'asr-hq', version: '1.0.0' }] }, ASR_TYPES);
    expect(list.map((p) => p.status)).toEqual(['not-installed']);
  });
});

import { createRequire } from 'module';
import { MANUAL_PACKS, manualPackById } from '../../../electron/shared/audio-packs.js';

const require = createRequire(import.meta.url);

describe('link-only packs', () => {
  it('merges the hand-placed link into the manifest entry of the same id', () => {
    const list = computePackList([], { packs: [{ id: 'asr-hq-qwen3-0.6b', type: 'asr-hq', version: '1.0.0', file: 'x.zip' }] }, ASR_TYPES);
    expect(list[0].manual).toMatchObject({ dir: 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25' });
    expect(list[0].manual.url).toMatch(/^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\//);
    expect(list[0].file).toBe('x.zip');
  });

  it('a manifest that carries its own link keeps it', () => {
    const own = { dir: 'd', url: 'https://elsewhere/x.tar.bz2' };
    const list = computePackList([], { packs: [{ id: 'asr-hq-qwen3-0.6b', type: 'asr-hq', version: '1.0.0', manual: own }] }, ASR_TYPES);
    expect(list[0].manual).toEqual(own);
  });

  it('every catalog entry mirrors the release source definition', () => {
    const { PACKS } = require('../../../scripts/fetch/audio-model-sources.js');
    for (const m of MANUAL_PACKS) {
      const src = PACKS.find((p) => p.id === m.id);
      expect(src, m.id).toBeTruthy();
      expect(m).toMatchObject({ type: src.type, version: src.version, model: src.model, files: src.files, languages: src.languages, engine: src.engine });
      expect(m.manual).toEqual(src.manual);
      expect(m.manual.dir).toBe(m.model);
      expect(manualPackById(m.id)).toBe(m);
    }
    expect(manualPackById('nope')).toBeNull();
  });
});

describe('withVoiceRequirements', () => {
  const list = [
    { id: 'gsv-base', type: 'tts-base', status: 'not-installed', size: 300 },
    { id: 'gsv-g2pw', type: 'tts-base', status: 'installed', size: 200 },
    { id: 'gsv-gove', type: 'tts-voice', status: 'not-installed', base: ['gsv-base', 'gsv-g2pw'], size: 250 },
    { id: 'tts-kokoro-zh-en', type: 'tts-voice', status: 'installed', size: 340 },
  ];

  it('drops base packs and tells a voice what it still has to download', () => {
    const out = withVoiceRequirements(list);
    expect(out.map((p) => p.id)).toEqual(['gsv-gove', 'tts-kokoro-zh-en']);
    expect(out[0].requires).toEqual({ ids: ['gsv-base', 'gsv-g2pw'], missing: ['gsv-base'], size: 300, removesWith: ['gsv-g2pw'] });
    expect(out[1].requires).toBeUndefined();
  });

  it('keeps a base another installed voice still uses', () => {
    const both = [
      ...list.map((p) => (p.type === 'tts-base' ? { ...p, status: 'installed' } : p)),
      { id: 'gsv-other', type: 'tts-voice', status: 'orphaned', base: 'gsv-g2pw' },
    ];
    const gove = withVoiceRequirements(both).find((p) => p.id === 'gsv-gove');
    expect(gove.requires.missing).toEqual([]);
    expect(gove.requires.removesWith).toEqual(['gsv-base']);
  });
});

describe('markNeedsApp', () => {
  it('flags only packs made for a newer app, with the version to update to', () => {
    const list = [
      { id: 'gsv-gove', minApp: '0.5.11' },
      { id: 'tts-kokoro-zh-en' },
      { id: 'future', minApp: '0.6.0' },
    ];
    const out = markNeedsApp(list, '0.5.11');
    expect(out.map((p) => p.needsApp)).toEqual([undefined, undefined, '0.6.0']);
    expect(markNeedsApp(list, '0.5.10')[0].needsApp).toBe('0.5.11');
  });
});
