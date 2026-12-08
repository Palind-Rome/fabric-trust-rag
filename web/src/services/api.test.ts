import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiClientOptions, type OriginEvent } from './api';
import { ApiError, NetworkError } from './errors';
import { MockBackend } from './mockBackend';

const BASE = 'http://backend.test';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function client(overrides: Partial<ApiClientOptions> & Pick<ApiClientOptions, 'mode'>) {
  const events: OriginEvent[] = [];
  const api = createApiClient({
    baseUrl: BASE,
    orgId: 'org2',
    mock: new MockBackend({ now: () => new Date('2026-12-08T00:00:00Z') }),
    onOrigin: (event) => events.push(event),
    ...overrides,
  });
  return { api, events };
}

const unreachable = vi.fn<typeof fetch>(async () => {
  throw new TypeError('Failed to fetch');
});

describe('请求构造', () => {
  it('携带机构身份头、JSON 请求体，并跳过未设置的查询参数', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { items: [], total: 0, data_source: 'live' }));
    const { api, events } = client({ mode: 'live', fetchImpl });

    await api.listDocuments({ status: 'APPROVED', limit: 10 });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${BASE}/api/v1/documents?status=APPROVED&limit=10`);
    expect((init?.headers as Record<string, string>)['X-Org-Id']).toBe('org2');
    expect(events).toEqual([{ origin: 'backend', path: '/api/v1/documents' }]);

    fetchImpl.mockResolvedValueOnce(jsonResponse(200, {}));
    await api.approveDocument('doc/有空格 1', { version: 1, comment: '同意' });
    const [approveUrl, approveInit] = fetchImpl.mock.calls[1];
    expect(approveUrl).toBe(`${BASE}/api/v1/documents/${encodeURIComponent('doc/有空格 1')}/approve`);
    expect(approveInit?.method).toBe('POST');
    expect(JSON.parse(approveInit?.body as string)).toEqual({ version: 1, comment: '同意' });
  });
});

describe('数据源模式', () => {
  it('live：后端不可达时直接抛出 NetworkError，不回退', async () => {
    const { api, events } = client({ mode: 'live', fetchImpl: unreachable });
    await expect(api.overview()).rejects.toBeInstanceOf(NetworkError);
    expect(events).toEqual([]);
  });

  it('auto：后端不可达时回退到内置演示数据，并如实标注来源', async () => {
    const { api, events } = client({ mode: 'auto', fetchImpl: unreachable });
    const overview = await api.overview();
    expect(overview.data_source).toBe('mock');
    expect(events).toEqual([{ origin: 'builtin', path: '/api/v1/overview', reason: 'network' }]);
  });

  it('auto：后端可达但返回 503 时如实抛出错误，不用演示数据冒充', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(503, {
        error: {
          code: 'DEPENDENCY_UNAVAILABLE',
          message: '知识入库管线尚未接入',
          component: 'knowledge-pipeline',
          required_issue: '#15, #10',
        },
      }),
    );
    const { api, events } = client({ mode: 'auto', fetchImpl });
    const error = await api.listDocuments().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE', requiredIssue: '#15, #10' });
    expect(events).toEqual([]);
  });

  it('mock：完全不访问网络', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { api, events } = client({ mode: 'mock', fetchImpl });
    const alerts = await api.listAlerts();
    expect(alerts.data_source).toBe('mock');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events).toEqual([{ origin: 'builtin', path: '/api/v1/alerts', reason: 'forced' }]);
  });

  it('auto 回退时内置演示数据同样执行机构权限规则', async () => {
    const pending = new MockBackend().listDocuments({ status: 'PENDING', limit: 100 }).items[0];
    const { api } = client({ mode: 'auto', fetchImpl: unreachable, orgId: 'org1' });
    await expect(api.approveDocument(pending.doc_id, { version: 1 })).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });
});

describe('错误处理', () => {
  it('超时转换为 timeout 类型的 NetworkError', async () => {
    const hanging = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const { api } = client({ mode: 'live', fetchImpl: hanging, timeoutMs: 20 });
    await expect(api.health()).rejects.toMatchObject({ name: 'NetworkError', kind: 'timeout' });
  });

  it('非统一错误结构的响应退化为 HTTP_<status>', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('Bad Gateway', { status: 502 }));
    const { api } = client({ mode: 'live', fetchImpl });
    await expect(api.health()).rejects.toMatchObject({ status: 502, code: 'HTTP_502' });
  });

  it('成功响应但 JSON 无法解析时报 INVALID_RESPONSE', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('<html>', { status: 200 }));
    const { api } = client({ mode: 'live', fetchImpl });
    await expect(api.health()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});

describe('连接探测', () => {
  it('区分后端在线、不可达、报错与内置演示', async () => {
    const health = { status: 'ok', service: 'x', version: '0.1.0', mode: 'live', components: {}, timestamp: '' };
    expect(await client({ mode: 'auto', fetchImpl: vi.fn<typeof fetch>(async () => jsonResponse(200, health)) }).api.probe())
      .toMatchObject({ kind: 'backend', health: { mode: 'live' } });
    expect(await client({ mode: 'auto', fetchImpl: unreachable }).api.probe()).toMatchObject({ kind: 'unreachable' });
    expect(
      await client({ mode: 'live', fetchImpl: vi.fn<typeof fetch>(async () => jsonResponse(500, {})) }).api.probe(),
    ).toMatchObject({ kind: 'error' });
    expect(await client({ mode: 'mock' }).api.probe()).toMatchObject({ kind: 'builtin', health: { mode: 'mock' } });
  });
});
