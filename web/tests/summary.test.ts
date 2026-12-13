import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import sample from '../src/pages/summary.json';

test('离线大屏与已发布的仿真基准一致', () => {
  const report = JSON.parse(readFileSync('../experiments/outputs/summary.json', 'utf8'));
  expect(sample.data_source).toBe('mock');
  expect(sample.security).toHaveLength(18);
  if (report.data_source === 'mock') expect(sample).toEqual(report);
});
