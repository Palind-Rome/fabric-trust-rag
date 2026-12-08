import { ChevronDown, Info, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { API_MODES, API_MODE_LABELS, isApiMode } from '../../config/env';
import { describeConnection } from '../../context/connection';
import { useSession } from '../../context/session';
import type { ComponentState } from '../../types/api';
import { TONE_STYLES } from '../ui/tone';

const COMPONENT_LABELS: Readonly<Record<string, string>> = {
  qdrant: 'Qdrant 向量库',
  fabric_gateway: 'Fabric Gateway',
  ipfs: 'IPFS 原文存证',
};

const COMPONENT_STATES: Readonly<Record<ComponentState, { label: string; className: string }>> = {
  ok: { label: '正常', className: 'bg-brand-50 text-brand-700' },
  mock: { label: '仿真', className: 'bg-info-50 text-info-700' },
  degraded: { label: '降级', className: 'bg-warn-50 text-warn-700' },
  unavailable: { label: '不可用', className: 'bg-alert-50 text-alert-700' },
  disabled: { label: '未启用', className: 'bg-canvas text-muted' },
};

const formatTime = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });

/** 实时连接状态徽章，点击展开后端与各依赖组件的详情。 */
export function ConnectionBadge() {
  const { connection, apiMode, apiBaseUrl, refreshConnection } = useSession();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const display = describeConnection(connection);
  const tone = TONE_STYLES[display.tone];
  const health = 'health' in connection ? connection.health : null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm font-semibold whitespace-nowrap ${tone.pill}`}
      >
        <span className="relative flex size-2.5" aria-hidden="true">
          {display.tone === 'ok' && (
            <span className={`absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping ${tone.dot}`} />
          )}
          <span className={`relative inline-flex size-2.5 rounded-full ${tone.dot}`} />
        </span>
        {display.label}
        <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="后端连接详情"
          className="absolute right-0 top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-surface p-4 text-sm shadow-xl"
        >
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
            <dt className="text-muted">数据源</dt>
            <dd className="font-medium">{API_MODE_LABELS[apiMode]}</dd>
            <dt className="text-muted">后端地址</dt>
            <dd className="font-mono text-xs break-all">{apiBaseUrl}</dd>
            {health && (
              <>
                <dt className="text-muted">服务</dt>
                <dd>
                  {health.service} <span className="text-muted">v{health.version}</span>
                </dd>
                <dt className="text-muted">运行模式</dt>
                <dd className="font-mono text-xs">{health.mode}</dd>
              </>
            )}
            {'checkedAt' in connection && (
              <>
                <dt className="text-muted">上次检测</dt>
                <dd>{formatTime(connection.checkedAt)}</dd>
              </>
            )}
          </dl>

          {health && Object.keys(health.components).length > 0 && (
            <ul className="mt-3 space-y-2 border-t border-line-soft pt-3">
              {Object.entries(health.components).map(([key, component]) => {
                const state = COMPONENT_STATES[component.status] ?? COMPONENT_STATES.disabled;
                return (
                  <li key={key}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{COMPONENT_LABELS[key] ?? key}</span>
                      <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${state.className}`}>{state.label}</span>
                    </div>
                    {component.detail && <p className="mt-0.5 text-xs text-muted">{component.detail}</p>}
                  </li>
                );
              })}
            </ul>
          )}

          {'error' in connection && (
            <p className="mt-3 rounded-lg bg-alert-50 px-3 py-2 text-xs text-alert-700">{connection.error}</p>
          )}

          <button
            type="button"
            onClick={refreshConnection}
            className="mt-3 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 font-semibold hover:bg-canvas"
          >
            <RefreshCw aria-hidden="true" className="size-4" />
            重新检测
          </button>
        </div>
      )}
    </div>
  );
}

/** 数据源模式切换：自动（后端优先）/ 仅真实后端 / 内置演示数据。 */
export function DataSourceSelect() {
  const { apiMode, setApiMode } = useSession();
  const id = useId();

  return (
    <div className="inline-flex items-center gap-2">
      <label htmlFor={id} className="text-sm whitespace-nowrap text-muted">
        数据源
      </label>
      <select
        id={id}
        value={apiMode}
        onChange={(event) => {
          if (isApiMode(event.target.value)) setApiMode(event.target.value);
        }}
        className="h-9 cursor-pointer rounded-lg border border-line bg-surface px-2 text-sm font-medium text-ink"
      >
        {API_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {API_MODE_LABELS[mode]}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 非 live 数据源时的醒目提示，防止把仿真数据误当作真实链上结果。 */
export function DataSourceBanner() {
  const { connection } = useSession();
  const { banner, tone } = describeConnection(connection);
  if (!banner) return null;
  const Icon = tone === 'alert' || tone === 'warn' ? TriangleAlert : Info;

  return (
    <div role="status" className={`flex items-start gap-2 border-t px-4 py-2 text-sm lg:px-8 ${TONE_STYLES[tone].banner}`}>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>{banner}</p>
    </div>
  );
}
