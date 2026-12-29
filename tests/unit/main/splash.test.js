// @vitest-environment node
// The startup colors live in three places that cannot import each other: the
// theme tokens, the splash (drawn before any stylesheet) and the native window.

import { describe, it, expect } from 'vitest';
import fs from 'fs';

const read = (file) => fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
const app = read('src/styles/App.css');
const page = read('public/index.html');
const windows = read('electron/windows/window-manager.js');

const block = (css, selector) => css.slice(css.indexOf(`${selector} {`)).split('}')[0];
const token = (text, name) => text.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))[1];

describe('startup colors', () => {
  it.each([['light', ':root'], ['dark', '[data-theme="dark"]'], ['fresh', '[data-theme="fresh"]']])('%s is the same everywhere', (theme, selector) => {
    const tokens = block(app, selector);
    const splash = block(page, theme === 'light' ? ':root' : `:root${selector}`);
    expect(token(splash, '--splash-bg')).toBe(token(tokens, '--bg-primary'));
    expect(token(splash, '--splash-text')).toBe(token(tokens, '--text-primary'));
    expect(windows).toContain(`${theme}: '${token(tokens, '--bg-primary')}'`);
  });
});

describe('leaves', () => {
  const leaves = [...page.matchAll(/\['([a-z]{2,3})', '([^']+)', (-?\d+), (-?\d+), (\d+), (-?\d+)\]/g)]
    .map(([, lang, text, x, y]) => ({ lang, text, x: Number(x), y: Number(y) }));

  it('are many, and each language and word comes once', () => {
    expect(leaves.length).toBeGreaterThanOrEqual(40);
    expect(new Set(leaves.map((l) => l.lang)).size).toBe(leaves.length);
    expect(new Set(leaves.map((l) => l.text)).size).toBe(leaves.length);
  });

  it('fit the smallest main window (800 x 600)', () => {
    const trunkTop = 300 + 74; // .splash-tree
    for (const { x, y } of leaves) {
      expect(Math.abs(x)).toBeLessThan(330);
      expect(trunkTop + y).toBeGreaterThan(20);
    }
  });
});
