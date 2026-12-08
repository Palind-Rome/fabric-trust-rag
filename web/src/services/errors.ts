import type { ErrorDetail, FieldError } from '../types/api';

/** 后端（或内置演示数据）按 §3.6 统一错误结构返回的业务错误。界面请按 `code` 分支，不要解析 `message`。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly component: string | null;
  readonly requiredIssue: string | null;
  readonly fields: FieldError[];
  readonly detail: Record<string, unknown> | null;

  constructor(status: number, error: ErrorDetail) {
    super(error.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = error.code;
    this.component = error.component ?? null;
    this.requiredIssue = error.required_issue ?? null;
    this.fields = error.fields ?? [];
    this.detail = error.detail ?? null;
  }

  /** 由非 2xx 响应体构造；响应体不符合统一错误结构时退化为 `HTTP_<status>`。 */
  static fromResponse(status: number, payload: unknown): ApiError {
    if (isErrorEnvelope(payload)) return new ApiError(status, payload.error);
    return new ApiError(status, { code: `HTTP_${status}`, message: `请求失败（HTTP ${status}）` });
  }
}

export type NetworkErrorKind = 'network' | 'timeout';

/** 请求未得到任何 HTTP 响应（后端未启动、网络中断或超时）。 */
export class NetworkError extends Error {
  readonly kind: NetworkErrorKind;

  constructor(kind: NetworkErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NetworkError';
    this.kind = kind;
  }
}

function isErrorEnvelope(payload: unknown): payload is { error: ErrorDetail } {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return false;
  const error = (payload as { error: unknown }).error;
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as ErrorDetail).code === 'string' &&
    typeof (error as ErrorDetail).message === 'string'
  );
}

/** 生成适合直接展示给用户的错误说明。 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const issue = error.requiredIssue ? `（依赖 ${error.requiredIssue}）` : '';
    return `${error.message}${issue}`;
  }
  if (error instanceof NetworkError) return error.message;
  if (error instanceof Error) return error.message;
  return '发生未知错误';
}
