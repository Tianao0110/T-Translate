// pickMonitorForRect: the capture monitor with the largest physical overlap
// with a display's screen rectangle.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { pickMonitorForRect } = require('../../../electron/screenshot/monitor-match.js');

const rect = (x, y, width, height) => ({ x, y, width, height });

describe('pickMonitorForRect', () => {
  it('matches side-by-side monitors at the same scale', () => {
    const monitors = [rect(0, 0, 1920, 1080), rect(1920, 0, 1920, 1080)];
    expect(pickMonitorForRect(rect(0, 0, 1920, 1080), monitors)).toBe(monitors[0]);
    expect(pickMonitorForRect(rect(1920, 0, 1920, 1080), monitors)).toBe(monitors[1]);
  });

  it('matches a 1080p monitor right of a 4K main at 200%', () => {
    const monitors = [rect(0, 0, 3840, 2160), rect(3840, 0, 1920, 1080)];
    expect(pickMonitorForRect(rect(3840, 0, 1920, 1080), monitors)).toBe(monitors[1]);
    expect(pickMonitorForRect(rect(0, 0, 3840, 2160), monitors)).toBe(monitors[0]);
  });

  it('matches a 1080p monitor right of a 2560x1600 main at 150%', () => {
    const monitors = [rect(0, 0, 2560, 1600), rect(2560, 0, 1920, 1080)];
    expect(pickMonitorForRect(rect(2560, 0, 1920, 1080), monitors)).toBe(monitors[1]);
    expect(pickMonitorForRect(rect(0, 0, 2561, 1601), monitors)).toBe(monitors[0]);
  });

  it('matches a monitor to the left with negative coordinates', () => {
    const monitors = [rect(0, 0, 2560, 1440), rect(-1920, 0, 1920, 1080)];
    expect(pickMonitorForRect(rect(-1920, 0, 1920, 1080), monitors)).toBe(monitors[1]);
  });

  it('matches a monitor above', () => {
    const monitors = [rect(0, 0, 2560, 1440), rect(0, -1080, 1920, 1080)];
    expect(pickMonitorForRect(rect(0, -1080, 1920, 1080), monitors)).toBe(monitors[1]);
  });

  it('tolerates a screen rectangle off by two pixels from rounding', () => {
    const monitors = [rect(-1920, 0, 1920, 1080), rect(0, 0, 2560, 1600)];
    expect(pickMonitorForRect(rect(0, 0, 2561, 1602), monitors)).toBe(monitors[1]);
  });

  it('returns null when nothing overlaps', () => {
    expect(pickMonitorForRect(rect(5000, 0, 100, 100), [rect(0, 0, 1920, 1080)])).toBeNull();
    expect(pickMonitorForRect(rect(1920, 0, 100, 100), [rect(0, 0, 1920, 1080)])).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(pickMonitorForRect(rect(0, 0, 100, 100), [])).toBeNull();
  });
});
