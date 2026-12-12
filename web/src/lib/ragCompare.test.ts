import { describe, expect, it } from 'vitest';
import type { RagMode, RagQueryResponse } from '../types/api';
import { latencySegments, orderResults } from './ragCompare';

const result = (mode: RagMode): RagQueryResponse => ({
  mode,
  query: '问题',
  answer: '回答',
  latency_ms: { retrieval: 1, verification: 2, generation: 3, total: 6 },
  used_chunks: [],
  blocked_chunks: [],
});

describe('三模式结果排序', () => {
  it('按传统 → 存证 → 可信排列，并跳过缺失模式', () => {
    expect(orderResults([result('trusted'), result('traditional')]).map((item) => item.mode)).toEqual([
      'traditional',
      'trusted',
    ]);
    expect(orderResults([result('basic_blockchain'), result('trusted'), result('traditional')]).map((item) => item.mode)).toEqual([
      'traditional',
      'basic_blockchain',
      'trusted',
    ]);
    expect(orderResults([])).toEqual([]);
  });
});

describe('耗时分解', () => {
  it('按总耗时计算三段占比', () => {
    const segments = latencySegments({ retrieval: 10, verification: 5, generation: 85, total: 100 });
    expect(segments.map((segment) => segment.label)).toEqual(['检索', '验真', '生成']);
    expect(segments.map((segment) => segment.percent)).toEqual([10, 5, 85]);
  });

  it('总耗时为 0 时不产生 NaN', () => {
    expect(latencySegments({ retrieval: 0, verification: 0, generation: 0, total: 0 }).map((segment) => segment.percent)).toEqual([
      0, 0, 0,
    ]);
  });

  it('总耗时缺失时回退为三段之和', () => {
    expect(latencySegments({ retrieval: 1, verification: 1, generation: 2, total: 0 }).map((segment) => segment.percent)).toEqual([
      25, 25, 50,
    ]);
  });
});
