import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import Leaving from '../../../src/components/shared/Leaving.jsx';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Leaving', () => {
  it('keeps the last content for a moment, out of reach, then drops it', () => {
    const { rerender } = render(<Leaving><p>first</p></Leaving>);
    rerender(<Leaving><p>latest</p></Leaving>);
    rerender(<Leaving>{null}</Leaving>);
    const wrap = screen.getByText('latest').parentElement;
    expect(wrap).toHaveClass('leaving');
    expect(wrap).toHaveAttribute('inert');
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByText('latest')).toBeNull();
  });

  it('shows new content at once when it comes back while leaving', () => {
    const { rerender } = render(<Leaving><p>one</p></Leaving>);
    rerender(<Leaving>{null}</Leaving>);
    act(() => vi.advanceTimersByTime(50));
    rerender(<Leaving><p>two</p></Leaving>);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByText('two').parentElement).not.toHaveClass('leaving');
    expect(screen.queryByText('one')).toBeNull();
  });
});
