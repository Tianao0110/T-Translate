// @vitest-environment node
// Who gets asked to switch the GPU on: only someone it would clearly help.

import { describe, it, expect } from 'vitest';
import { gpuOffer, shortCardName } from '../../../electron/policy/gpu-offer.js';

const GB = 1024 ** 3;
const NVIDIA = { typeName: 'gpu', name: 'Vulkan0', description: 'NVIDIA GeForce RTX 4090 Laptop GPU', memory: { total: 16 * GB } };
const IGPU = { typeName: 'igpu', name: 'Vulkan1', description: 'AMD Radeon(TM) 610M', memory: { total: 16 * GB } };
const llm = (devices, provider = 'cpu') => ({ resident: provider && { provider }, runtime: { devices } });

describe('gpuOffer', () => {
  it('asks when the model sits on the CPU next to a discrete card', () => {
    expect(gpuOffer({ decided: false, llm: llm([IGPU, NVIDIA]) })).toEqual({ card: 'RTX 4090' });
  });

  it.each([
    ['the user already answered', { decided: true, llm: llm([NVIDIA]) }],
    ['the model is not in use', { decided: false, llm: llm([NVIDIA], null) }],
    ['it runs on the card already', { decided: false, llm: llm([NVIDIA], 'gpu') }],
    ['there are only integrated graphics', { decided: false, llm: llm([IGPU]) }],
    ['the card is too small for the model', { decided: false, llm: llm([{ ...NVIDIA, memory: { total: 2 * GB } }]) }],
    ['nothing is known yet', { decided: false, llm: { resident: { provider: 'cpu' }, runtime: null } }],
  ])('stays quiet when %s', (_why, input) => {
    expect(gpuOffer(input)).toBeNull();
  });

  it('names cards the way people do', () => {
    expect(shortCardName('AMD Radeon RX 7800 XT')).toBe('RX 7800 XT');
    expect(shortCardName('Intel(R) Arc(TM) A770 Graphics')).toBe('Arc A770');
    expect(shortCardName('NVIDIA GeForce GTX 1660 Ti')).toBe('GTX 1660 Ti');
  });
});
