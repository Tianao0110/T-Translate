import { describe, it, expect } from 'vitest';
import { cleanTranslationOutput as clean } from '../../../src/core/text.js';

describe('cleanTranslationOutput', () => {
  it('keeps brackets that belong to the text', () => {
    expect(clean('按 Ctrl+C（Mac 上是 Cmd+C）复制', 'Press Ctrl+C (Cmd+C on Mac) to copy')).toBe('按 Ctrl+C（Mac 上是 Cmd+C）复制');
    expect(clean('先调用 foo(bar)', 'Call foo(bar) first')).toBe('先调用 foo(bar)');
    expect(clean('他走了（真的）', 'He left')).toBe('他走了（真的）');
  });

  it('drops a closing note the model added, not one the source has', () => {
    expect(clean('你好（注：这是问候语）', 'Hello')).toBe('你好');
    expect(clean('你好 (Note: a greeting)', 'Hello')).toBe('你好');
    expect(clean('价格如下（注：不含税）', 'Prices (Note: tax excluded)')).toBe('价格如下（注：不含税）');
  });

  it('drops a label the source does not start with', () => {
    expect(clean('翻译：你好', 'Hello')).toBe('你好');
    expect(clean('翻译：一门手艺', 'Translation: a craft')).toBe('翻译：一门手艺');
  });

  it('unwraps quotes only as a pair, and only when the source has none', () => {
    expect(clean('"你好"', 'Hello')).toBe('你好');
    expect(clean('【注意】请先保存', 'Note: save first')).toBe('【注意】请先保存');
    expect(clean('“甲”和“乙”', 'A and B')).toBe('“甲”和“乙”');
    expect(clean('“你好”', '"Hello"')).toBe('“你好”');
  });

  it('is empty when nothing was translated', () => {
    expect(clean('Hello', 'Hello')).toBe('');
    expect(clean('', 'Hello')).toBe('');
  });
});
