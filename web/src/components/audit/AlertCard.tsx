import { Check, Copy, History, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatDateTime, shortHash } from '../../lib/format';
import { REASON_META } from '../../lib/audit';
import type { AlertRecord } from '../../types/api';
import { OrgChip } from '../ui/Badges';
import { TONE_STYLES } from '../ui/tone';
import { HashCompare } from './HashCompare';

type CopyState = 'idle' | 'copied' | 'failed';

/** 告警交易 ID：默认缩写，可一键复制完整值；剪贴板不可用（如非 HTTPS 访问）时展开完整值供手动选择。 */
function TxId({ value }: { value: string }) {
  const [state, setState] = useState<CopyState>('idle');

  useEffect(() => {
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('当前页面无法使用剪贴板');
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  return (
    <dd className="flex min-w-0 items-center gap-1">
      <span className={`font-mono ${state === 'failed' ? 'break-all select-all' : ''}`} title={value}>
        {state === 'failed' ? value : shortHash(value)}
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={state === 'failed' ? '复制失败，请手动选择交易 ID' : '复制完整告警交易 ID'}
        title={state === 'failed' ? '复制失败，请手动选择' : '复制完整交易 ID'}
        className="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted hover:bg-canvas hover:text-ink"
      >
        {state === 'copied' ? (
          <Check aria-hidden="true" className="size-3.5 text-brand-600" />
        ) : state === 'failed' ? (
          <X aria-hidden="true" className="size-3.5 text-alert-700" />
        ) : (
          <Copy aria-hidden="true" className="size-3.5" />
        )}
      </button>
      <span role="status" className="sr-only">
        {state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : ''}
      </span>
    </dd>
  );
}

/**
 * 一条链上投毒拦截告警：攻击类型、哈希比对、告警交易与发现机构。
 * `focused` 为真（审计页按 `?tx=` 定位到它）时高亮，并在出现时滚动到视野中央、移入焦点。
 */
export function AlertCard({ alert, focused = false, onTrace }: { alert: AlertRecord; focused?: boolean; onTrace: () => void }) {
  const meta = REASON_META[alert.reason];
  const tone = TONE_STYLES[meta.tone];
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!focused || !ref.current) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    ref.current.focus({ preventScroll: true });
  }, [focused]);

  return (
    <article
      ref={ref}
      tabIndex={focused ? -1 : undefined}
      aria-current={focused ? 'true' : undefined}
      aria-labelledby={`${alert.alert_id}-title`}
      className={`scroll-mt-24 rounded-2xl border bg-surface p-4 ${
        focused ? 'border-info-500 ring-4 ring-info-200 outline-none' : 'border-line'
      }`}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tone.pill}`}>{meta.attack}</span>
          <span className="text-xs text-muted">
            {meta.label} · <code className="font-mono">{alert.reason}</code>
          </span>
          {focused && (
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE_STYLES.info.pill}`}>按交易 ID 定位</span>
          )}
        </div>
        <time dateTime={alert.timestamp} className="text-xs text-muted">
          {formatDateTime(alert.timestamp)}
        </time>
      </header>

      <h3 id={`${alert.alert_id}-title`} className="mt-2 font-mono text-sm font-semibold break-all">
        {alert.doc_id}#v{alert.version}#{alert.chunk_index}
      </h3>
      <p className="mt-1 text-sm text-muted">{meta.description}</p>

      <div className="mt-3">
        <HashCompare expected={alert.expected_hash} observed={alert.observed_hash} />
      </div>

      <footer className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3 text-xs">
        <dl className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex min-w-0 items-center gap-1">
            <dt className="shrink-0 text-muted">告警交易</dt>
            <TxId value={alert.tx_id} />
          </div>
          <div className="flex items-center gap-1">
            <dt className="text-muted">发现机构</dt>
            <dd>
              <OrgChip orgId={alert.detected_by_org} />
            </dd>
          </div>
          {alert.query_hash && (
            <div className="flex items-center gap-1">
              <dt className="text-muted">问题哈希</dt>
              <dd className="font-mono" title={alert.query_hash}>
                {shortHash(alert.query_hash)}
              </dd>
            </div>
          )}
          <div className="flex items-center gap-1">
            <dt className="text-muted">告警编号</dt>
            <dd className="font-mono">{alert.alert_id}</dd>
          </div>
        </dl>
        <button
          type="button"
          onClick={onTrace}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-sm font-semibold hover:bg-canvas"
        >
          <History aria-hidden="true" className="size-4" />
          文档溯源核验
        </button>
      </footer>
    </article>
  );
}
