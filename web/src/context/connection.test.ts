import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '../services/errors';
import type { HealthResponse } from '../types/api';
import { connectionFromProbe, describeConnection } from './connection';

const at = new Date('2026-12-08T00:00:00Z');
const health = (overrides: Partial<HealthResponse>): HealthResponse => ({
  status: 'ok',
  service: 'rag',
  version: '0.1.0',
  mode: 'live',
  components: {},
  timestamp: '2026-12-08T00:00:00Z',
  ...overrides,
});

describe('连接状态判定', () => {
  it('后端 live / mock / 降级分别标注', () => {
    expect(connectionFromProbe({ kind: 'backend', health: health({}) }, 'auto', at).status).toBe('live');
    expect(connectionFromProbe({ kind: 'backend', health: health({ mode: 'mock' }) }, 'auto', at).status).toBe('backend-mock');
    expect(connectionFromProbe({ kind: 'backend', health: health({ status: 'degraded' }) }, 'live', at).status).toBe('degraded');
  });

  it('后端不可达：auto 回退为演示数据，live 显示离线', () => {
    const result = { kind: 'unreachable', error: new NetworkError('network', '无法连接') } as const;
    expect(connectionFromProbe(result, 'auto', at).status).toBe('fallback');
    expect(connectionFromProbe(result, 'live', at).status).toBe('offline');
  });

  it('健康检查报错与内置演示', () => {
    const error = new ApiError(500, { code: 'HTTP_500', message: '内部错误' });
    expect(connectionFromProbe({ kind: 'error', error }, 'live', at)).toMatchObject({ status: 'error', error: '内部错误' });
    expect(connectionFromProbe({ kind: 'builtin', health: health({ mode: 'mock' }) }, 'mock', at).status).toBe('builtin');
  });

  it('只有真实 live 后端不显示仿真数据提示', () => {
    expect(describeConnection(connectionFromProbe({ kind: 'backend', health: health({}) }, 'auto', at)).banner).toBeNull();
    for (const status of ['backend-mock', 'builtin', 'fallback'] as const) {
      const state =
        status === 'fallback'
          ? { status, error: 'x', checkedAt: '' }
          : { status, health: health({ mode: 'mock' }), checkedAt: '' };
      expect(describeConnection(state).banner).toMatch(/仿真数据/);
    }
  });
});
