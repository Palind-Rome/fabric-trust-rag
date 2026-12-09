import { History } from 'lucide-react';
import { formatDateTime, shortHash } from '../../lib/format';
import { REASON_META } from '../../lib/audit';
import type { AlertRecord } from '../../types/api';
import { OrgChip } from '../ui/Badges';
import { TONE_STYLES } from '../ui/tone';
import { HashCompare } from './HashCompare';

/** 一条链上投毒拦截告警：攻击类型、哈希比对、告警交易与发现机构。 */
export function AlertCard({ alert, onTrace }: { alert: AlertRecord; onTrace: () => void }) {
  const meta = REASON_META[alert.reason];
  const tone = TONE_STYLES[meta.tone];

  return (
    <article aria-labelledby={`${alert.alert_id}-title`} className="rounded-2xl border border-line bg-surface p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tone.pill}`}>{meta.attack}</span>
          <span className="text-xs text-muted">
            {meta.label} · <code className="font-mono">{alert.reason}</code>
          </span>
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
        <dl className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex items-center gap-1">
            <dt className="text-muted">告警交易</dt>
            <dd className="font-mono" title={alert.tx_id}>
              {shortHash(alert.tx_id)}
            </dd>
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
