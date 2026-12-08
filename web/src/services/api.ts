/**
 * RAG 后端 API Client（契约 §3）。
 *
 * 三种数据源模式：
 * - `live`：只访问真实后端，连接失败直接报错；
 * - `mock`：只使用浏览器内置演示数据（离线演示）；
 * - `auto`：优先访问后端，仅当后端完全不可达（网络错误 / 超时）时回退到内置演示数据。
 *   后端可达但返回错误（如 503 DEPENDENCY_UNAVAILABLE）时如实抛出，绝不拿演示数据冒充后端结果。
 *
 * 每次请求都会通过 `onOrigin` 报告数据实际来源，界面据此展示「仿真数据」提示。
 */
import type {
  AlertListResponse,
  AttackResetResponse,
  AttackSimulateRequest,
  AttackSimulateResponse,
  AttackStatusResponse,
  DocumentActionRequest,
  DocumentActionResponse,
  DocumentCreateRequest,
  DocumentCreateResponse,
  DocumentHistoryResponse,
  DocumentListParams,
  DocumentListResponse,
  ExperimentMetricsResponse,
  HealthResponse,
  OrgId,
  OverviewResponse,
  RagCompareRequest,
  RagCompareResponse,
  RagQueryRequest,
  RagQueryResponse,
} from '../types/api';
import { ApiError, NetworkError, type NetworkErrorKind } from './errors';
import { MockBackend } from './mockBackend';

export type ApiMode = 'auto' | 'live' | 'mock';

/** 数据实际来源：真实后端，或浏览器内置演示数据。 */
export type ResponseOrigin = 'backend' | 'builtin';

export interface OriginEvent {
  origin: ResponseOrigin;
  path: string;
  /** `forced`：数据源被设置为内置演示；其余为 auto 模式下的回退原因。 */
  reason?: NetworkErrorKind | 'forced';
}

export type ProbeResult =
  | { kind: 'backend'; health: HealthResponse }
  | { kind: 'builtin'; health: HealthResponse }
  | { kind: 'unreachable'; error: NetworkError }
  | { kind: 'error'; error: ApiError };

export interface ApiClientOptions {
  /** 后端根地址，如 `http://localhost:8000`（不含末尾斜杠）。 */
  baseUrl: string;
  mode: ApiMode;
  /** 当前操作机构，作为 `X-Org-Id` 请求头发送。 */
  orgId: OrgId;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 内置演示后端；需在多个 client 间共享状态时传入同一实例。 */
  mock?: MockBackend;
  onOrigin?: (event: OriginEvent) => void;
}

export interface ApiClient {
  readonly baseUrl: string;
  readonly mode: ApiMode;
  readonly orgId: OrgId;
  /** 仅探测后端健康状态（不回退），供连接状态徽章使用。 */
  probe(): Promise<ProbeResult>;
  health(): Promise<HealthResponse>;
  overview(): Promise<OverviewResponse>;
  listDocuments(params?: DocumentListParams): Promise<DocumentListResponse>;
  documentHistory(docId: string): Promise<DocumentHistoryResponse>;
  createDocument(body: DocumentCreateRequest): Promise<DocumentCreateResponse>;
  approveDocument(docId: string, body: DocumentActionRequest): Promise<DocumentActionResponse>;
  rejectDocument(docId: string, body: DocumentActionRequest): Promise<DocumentActionResponse>;
  revokeDocument(docId: string, body: DocumentActionRequest): Promise<DocumentActionResponse>;
  simulateAttack(body: AttackSimulateRequest): Promise<AttackSimulateResponse>;
  attackStatus(): Promise<AttackStatusResponse>;
  resetAttacks(): Promise<AttackResetResponse>;
  ragQuery(body: RagQueryRequest): Promise<RagQueryResponse>;
  ragCompare(body: RagCompareRequest): Promise<RagCompareResponse>;
  listAlerts(): Promise<AlertListResponse>;
  experimentMetrics(): Promise<ExperimentMetricsResponse>;
}

export const DEFAULT_TIMEOUT_MS = 8000;

type HttpMethod = 'GET' | 'POST';
type QueryValue = string | number | undefined;

interface CallSpec<T> {
  method: HttpMethod;
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  mock: (backend: MockBackend, orgId: OrgId) => T;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return `${baseUrl}${path}${search ? `?${search}` : ''}`;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl, mode, orgId, timeoutMs = DEFAULT_TIMEOUT_MS, onOrigin } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let mockBackend = options.mock;
  const builtin = () => (mockBackend ??= new MockBackend());

  async function requestBackend<T>(spec: Omit<CallSpec<T>, 'mock'>): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Org-Id': orgId };
    if (spec.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(buildUrl(baseUrl, spec.path, spec.query), {
        method: spec.method,
        headers,
        body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
        signal: controller.signal,
      });
    } catch (cause) {
      if (controller.signal.aborted) {
        throw new NetworkError('timeout', `请求 ${spec.path} 超时（${timeoutMs} ms）`, { cause });
      }
      throw new NetworkError('network', `无法连接 RAG 后端 ${baseUrl || '（同源）'}`, { cause });
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text();
    const parsed = text ? parseJson(text) : ({ ok: true, value: null } as const);
    if (!response.ok) throw ApiError.fromResponse(response.status, parsed.ok ? parsed.value : null);
    if (!parsed.ok) {
      throw new ApiError(response.status, {
        code: 'INVALID_RESPONSE',
        message: `后端 ${spec.path} 返回了无法解析的 JSON`,
      });
    }
    return parsed.value as T;
  }

  async function call<T>(spec: CallSpec<T>): Promise<T> {
    if (mode === 'mock') {
      onOrigin?.({ origin: 'builtin', path: spec.path, reason: 'forced' });
      return spec.mock(builtin(), orgId);
    }
    try {
      const result = await requestBackend<T>(spec);
      onOrigin?.({ origin: 'backend', path: spec.path });
      return result;
    } catch (error) {
      if (mode === 'auto' && error instanceof NetworkError) {
        onOrigin?.({ origin: 'builtin', path: spec.path, reason: error.kind });
        return spec.mock(builtin(), orgId);
      }
      throw error;
    }
  }

  const docPath = (docId: string, action?: string) =>
    `/api/v1/documents/${encodeURIComponent(docId)}${action ? `/${action}` : ''}`;

  return {
    baseUrl,
    mode,
    orgId,

    async probe() {
      if (mode === 'mock') return { kind: 'builtin', health: builtin().health() };
      try {
        const health = await requestBackend<HealthResponse>({ method: 'GET', path: '/api/v1/health' });
        return { kind: 'backend', health };
      } catch (error) {
        if (error instanceof NetworkError) return { kind: 'unreachable', error };
        if (error instanceof ApiError) return { kind: 'error', error };
        throw error;
      }
    },

    health: () => call({ method: 'GET', path: '/api/v1/health', mock: (m) => m.health() }),
    overview: () => call({ method: 'GET', path: '/api/v1/overview', mock: (m) => m.overview() }),

    listDocuments: (params = {}) =>
      call({
        method: 'GET',
        path: '/api/v1/documents',
        query: { status: params.status, domain: params.domain, limit: params.limit, offset: params.offset },
        mock: (m) => m.listDocuments(params),
      }),
    documentHistory: (docId) =>
      call({ method: 'GET', path: docPath(docId, 'history'), mock: (m) => m.documentHistory(docId) }),
    createDocument: (body) =>
      call({ method: 'POST', path: '/api/v1/documents', body, mock: (m, org) => m.createDocument(body, org) }),
    approveDocument: (docId, body) =>
      call({ method: 'POST', path: docPath(docId, 'approve'), body, mock: (m, org) => m.approveDocument(docId, body, org) }),
    rejectDocument: (docId, body) =>
      call({ method: 'POST', path: docPath(docId, 'reject'), body, mock: (m, org) => m.rejectDocument(docId, body, org) }),
    revokeDocument: (docId, body) =>
      call({ method: 'POST', path: docPath(docId, 'revoke'), body, mock: (m, org) => m.revokeDocument(docId, body, org) }),

    simulateAttack: (body) =>
      call({ method: 'POST', path: '/api/v1/attacks/simulate', body, mock: (m) => m.simulateAttack(body) }),
    attackStatus: () => call({ method: 'GET', path: '/api/v1/attacks/status', mock: (m) => m.attackStatus() }),
    resetAttacks: () => call({ method: 'POST', path: '/api/v1/attacks/reset', mock: (m) => m.resetAttacks() }),

    ragQuery: (body) =>
      call({ method: 'POST', path: '/api/v1/rag/query', body, mock: (m, org) => m.ragQuery(body, org) }),
    ragCompare: (body) =>
      call({ method: 'POST', path: '/api/v1/rag/compare', body, mock: (m, org) => m.ragCompare(body, org) }),

    listAlerts: () => call({ method: 'GET', path: '/api/v1/alerts', mock: (m) => m.listAlerts() }),
    experimentMetrics: () =>
      call({ method: 'GET', path: '/api/v1/metrics/experiments', mock: (m) => m.experimentMetrics() }),
  };
}
