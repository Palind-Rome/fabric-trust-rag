import type { ApiMode } from '../services/api';

export const API_MODES = ['auto', 'live', 'mock'] as const satisfies readonly ApiMode[];
export const DEFAULT_API_BASE_URL = 'http://localhost:8000';

export const API_MODE_LABELS: Readonly<Record<ApiMode, string>> = {
  auto: '自动（后端优先）',
  live: '仅真实后端',
  mock: '内置演示数据',
};

export function isApiMode(value: unknown): value is ApiMode {
  return typeof value === 'string' && (API_MODES as readonly string[]).includes(value);
}

/** 解析 `VITE_API_MODE`；缺省为 `auto`，非法值立即报错（Fail Fast）。 */
export function parseApiMode(raw: string | undefined): ApiMode {
  const value = raw?.trim();
  if (!value) return 'auto';
  if (isApiMode(value)) return value;
  throw new Error(`VITE_API_MODE 配置非法：「${raw}」，可选值为 ${API_MODES.join(' | ')}`);
}

/**
 * 解析 `VITE_API_BASE_URL`：
 * - 未设置：默认 `http://localhost:8000`（本地开发直连后端）；
 * - 显式设为空字符串：同源访问 `/api/...`，由部署环境反向代理（web/Dockerfile + nginx.conf 即如此）；
 * - 以 `/` 开头的同源路径前缀，或 http(s) 绝对地址；均去掉末尾斜杠。
 */
export function parseApiBaseUrl(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_API_BASE_URL;
  const value = raw.trim();
  if (!value) return '';
  if (value.startsWith('/')) return value.replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`VITE_API_BASE_URL 配置非法：「${raw}」不是合法的 URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`VITE_API_BASE_URL 仅支持 http/https 协议，当前为「${url.protocol}」`);
  }
  return value.replace(/\/+$/, '');
}

export interface AppEnv {
  apiBaseUrl: string;
  apiMode: ApiMode;
}

/** 读取并校验前端构建期环境变量；配置非法时抛错，由入口渲染配置错误页。 */
export function loadAppEnv(env: ImportMetaEnv = import.meta.env): AppEnv {
  return {
    apiBaseUrl: parseApiBaseUrl(env.VITE_API_BASE_URL),
    apiMode: parseApiMode(env.VITE_API_MODE),
  };
}
