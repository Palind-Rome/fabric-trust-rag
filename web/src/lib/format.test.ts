import { describe, expect, it } from 'vitest';
import { formatDateTime, percent, shortHash } from './format';

describe('展示格式化', () => {
  it('长哈希缩写为首尾片段，短值原样返回', () => {
    expect(shortHash('52c46cc98534539df289415d9f9968b87820f172c91595ef58845016fb00eb99')).toBe('52c46cc9…00eb99');
    expect(shortHash('a71cd')).toBe('a71cd');
    expect(shortHash(null)).toBe('—');
  });

  it('百分比四舍五入，总数为 0 时返回 0', () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(2, 0)).toBe(0);
  });

  it('无效时间显示为破折号', () => {
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
  });
});
