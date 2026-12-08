import type { ComponentState } from '../../types/api';

/** `GET /api/v1/health` 中 components 的展示名称。 */
export const COMPONENT_LABELS: Readonly<Record<string, string>> = {
  qdrant: 'Qdrant 向量库',
  fabric_gateway: 'Fabric Gateway',
  ipfs: 'IPFS 原文存证',
};

export const COMPONENT_STATES: Readonly<Record<ComponentState, { label: string; className: string }>> = {
  ok: { label: '正常', className: 'bg-brand-50 text-brand-700' },
  mock: { label: '仿真', className: 'bg-info-50 text-info-700' },
  degraded: { label: '降级', className: 'bg-warn-50 text-warn-700' },
  unavailable: { label: '不可用', className: 'bg-alert-50 text-alert-700' },
  disabled: { label: '未启用', className: 'bg-canvas text-muted' },
};
