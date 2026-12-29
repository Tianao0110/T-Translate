// @vitest-environment node
// Every window page carries a policy that lets nothing in from outside, and
// the policy still allows the inline scripts the page itself has.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import crypto from 'crypto';
import { builtPolicy, DEV_POLICY } from '../../../scripts/build/csp.js';

const page = (name) => fs.readFileSync(new URL(`../../../public/${name}.html`, import.meta.url), 'utf8');
const VITE_PAGES = ['index', 'selection', 'floating-window', 'pin'];
const PLAIN_PAGES = ['screenshot', 'child-pane'];
const OUTSIDE = /https:|http:\/\/(?!localhost|127\.0\.0\.1)|\*(?!['; ]|$)|'unsafe-eval'/;

describe('page security policy', () => {
  it.each(VITE_PAGES)('%s: built policy is closed and knows its inline scripts', (name) => {
    const html = page(name);
    const csp = builtPolicy(html);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(OUTSIDE);
    expect(csp.split(';').find((d) => d.includes('script-src'))).not.toContain('unsafe-inline');
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      expect(csp).toContain(crypto.createHash('sha256').update(code.replaceAll('\r\n', '\n')).digest('base64'));
    }
  });

  it.each(PLAIN_PAGES)('%s carries its own closed policy', (name) => {
    const csp = page(name).match(/Content-Security-Policy" content="([^"]+)"/)[1];
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(OUTSIDE);
  });

  it.each([...VITE_PAGES, ...PLAIN_PAGES])('%s has no inline event handlers, which the policy blocks', (name) => {
    expect(page(name)).not.toMatch(/<[^>]+\son[a-z]+=/);
  });

  it('the dev policy reaches only this machine', () => {
    expect(DEV_POLICY.replace(/(ws|http):\/\/(localhost|127\.0\.0\.1):\*/g, '')).not.toMatch(OUTSIDE);
  });
});
