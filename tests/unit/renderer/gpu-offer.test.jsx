import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import '../../../src/i18n.js';
import GpuOffer from '../../../src/components/MainWindow/GpuOffer.jsx';

let offer;
let emit;
let onboarding;
const setEnabled = vi.fn();
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
  offer = null;
  setEnabled.mockReset();
  onboarding = { loaded: true, showWelcome: false, hintSeen: vi.fn(() => false), dismissHint: vi.fn() };
  window.electron = {
    gpu: { status: async () => ({ offer }), setEnabled },
    tengine: { onEvent: (cb) => { emit = cb; return () => {}; } },
  };
});
afterEach(() => { vi.useRealTimers(); delete window.electron; });

const buttons = () => screen.queryAllByRole('button');
const answer = (llm) => setEnabled.mockResolvedValue({ success: true, engines: [{ id: 'llm', state: llm }] });

describe('GpuOffer', () => {
  it('appears after a request on the built-in model, not before', async () => {
    render(<GpuOffer onboarding={onboarding} />);
    await settle();
    expect(buttons()).toHaveLength(0);
    offer = { card: 'RTX 4090' };
    emit({ engine: 'llm', kind: 'request' });
    await settle();
    expect(screen.getByText(/RTX 4090/)).toBeInTheDocument();
  });

  it('"no" is remembered and the card goes', async () => {
    offer = { card: 'RTX 4090' };
    render(<GpuOffer onboarding={onboarding} />);
    await settle();
    fireEvent.click(buttons()[0]);
    expect(onboarding.dismissHint).toHaveBeenCalledWith('gpuOffer');
    expect(setEnabled).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.queryByText(/RTX 4090/)).toBeNull();
  });

  it('"yes" switches it on, tells the speed and leaves by itself', async () => {
    offer = { card: 'RTX 4090' };
    answer({ ok: true, provider: 'webgpu', tokPerSec: 210.4 });
    render(<GpuOffer onboarding={onboarding} />);
    await settle();
    fireEvent.click(buttons()[1]);
    await settle();
    expect(setEnabled).toHaveBeenCalledWith(true);
    expect(screen.getByText(/210/)).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(6100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.queryByText(/210/)).toBeNull();
  });

  it('a card that does not work says why and stays until closed', async () => {
    offer = { card: 'RTX 4090' };
    answer({ ok: false, provider: 'cpu', fallback: 'out of device memory' });
    render(<GpuOffer onboarding={onboarding} />);
    await settle();
    fireEvent.click(buttons()[1]);
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(screen.getByText('out of device memory')).toBeInTheDocument();
  });

  it.each([['seen before', { hintSeen: () => true }], ['the welcome dialog is up', { showWelcome: true }]])('does not ask when %s', async (_why, change) => {
    offer = { card: 'RTX 4090' };
    render(<GpuOffer onboarding={{ ...onboarding, ...change }} />);
    await settle();
    expect(buttons()).toHaveLength(0);
  });
});
