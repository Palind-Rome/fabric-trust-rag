import { describe, expect, it } from 'vitest';
import { DEFAULT_API_BASE_URL, parseApiBaseUrl, parseApiMode } from './env';

describe('环境变量解析', () => {
  it('数据源模式缺省为 auto，非法值立即报错', () => {
    expect(parseApiMode(undefined)).toBe('auto');
    expect(parseApiMode(' live ')).toBe('live');
    expect(() => parseApiMode('offline')).toThrow(/VITE_API_MODE/);
  });

  it('后端地址未设置时直连默认后端，显式置空时走同源反向代理', () => {
    expect(parseApiBaseUrl(undefined)).toBe(DEFAULT_API_BASE_URL);
    expect(parseApiBaseUrl('')).toBe('');
    expect(parseApiBaseUrl('  ')).toBe('');
    expect(parseApiBaseUrl('/')).toBe('');
  });

  it('后端地址支持绝对 URL 与同源路径，并去掉末尾斜杠', () => {
    expect(parseApiBaseUrl('http://127.0.0.1:8000/')).toBe('http://127.0.0.1:8000');
    expect(parseApiBaseUrl('/rag/')).toBe('/rag');
    expect(() => parseApiBaseUrl('localhost:8000')).toThrow(/http\/https/);
    expect(() => parseApiBaseUrl('not a url')).toThrow(/VITE_API_BASE_URL/);
  });
});
