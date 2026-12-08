import type { ApiMode, ProbeResult } from '../services/api';
import type { HealthResponse } from '../types/api';

/** 后端连接状态（由健康探测与请求回退事件共同决定）。 */
export type ConnectionState =
  | { status: 'checking' }
  | { status: 'live' | 'backend-mock' | 'degraded'; health: HealthResponse; checkedAt: string }
  | { status: 'builtin'; health: HealthResponse; checkedAt: string }
  | { status: 'fallback' | 'offline' | 'error'; error: string; checkedAt: string };

export type Tone = 'ok' | 'info' | 'warn' | 'alert' | 'neutral';

export interface ConnectionDisplay {
  label: string;
  tone: Tone;
  /** 非 live 时展示的数据来源提示；live 与检测中为 null。 */
  banner: string | null;
}

export function connectionFromProbe(result: ProbeResult, mode: ApiMode, at: Date): ConnectionState {
  const checkedAt = at.toISOString();
  switch (result.kind) {
    case 'builtin':
      return { status: 'builtin', health: result.health, checkedAt };
    case 'backend': {
      const { health } = result;
      if (health.status === 'degraded') return { status: 'degraded', health, checkedAt };
      return { status: health.mode === 'live' ? 'live' : 'backend-mock', health, checkedAt };
    }
    case 'unreachable':
      return { status: mode === 'auto' ? 'fallback' : 'offline', error: result.error.message, checkedAt };
    case 'error':
      return { status: 'error', error: result.error.message, checkedAt };
  }
}

export function describeConnection(state: ConnectionState): ConnectionDisplay {
  switch (state.status) {
    case 'checking':
      return { label: '正在连接后端…', tone: 'neutral', banner: null };
    case 'live':
      return { label: '后端在线 · live', tone: 'ok', banner: null };
    case 'backend-mock':
      return {
        label: '后端在线 · mock',
        tone: 'info',
        banner: 'RAG 后端运行在 mock 模式：链上记录与检索结果均为仿真数据，不能作为实验结果。',
      };
    case 'degraded':
      return {
        label: '后端降级运行',
        tone: 'warn',
        banner: 'RAG 后端部分依赖不可用（降级运行），相关功能可能返回 503，请查看连接详情。',
      };
    case 'builtin':
      return {
        label: '内置演示数据',
        tone: 'warn',
        banner: '当前数据源为浏览器内置演示数据：链上记录、哈希与告警均为仿真数据，仅用于界面演示。',
      };
    case 'fallback':
      return {
        label: '后端未连接 · 演示数据',
        tone: 'alert',
        banner: '无法连接 RAG 后端，已自动回退到浏览器内置演示数据：页面数据为仿真数据，不代表真实链上结果。',
      };
    case 'offline':
      return {
        label: '后端未连接',
        tone: 'alert',
        banner: '无法连接 RAG 后端，请启动 services/rag-backend，或在右上角把数据源切换为「自动」/「内置演示数据」。',
      };
    case 'error':
      return { label: '后端异常', tone: 'alert', banner: `RAG 后端健康检查失败：${state.error}` };
  }
}
