import { ChevronDown, ExternalLink, ShieldAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { REASON_META, auditAlertHref } from '../../lib/audit';
import { shortHash } from '../../lib/format';
import type { BlockedChunk, VerifyReason } from '../../types/api';
import { TONE_STYLES } from '../ui/tone';

/**
 * 可信 RAG 的红色拦截横幅：汇总被拦切片，展开后逐条展示拦截原因、
 * 原文预览、期望 / 实际哈希与告警上链交易，可跳转审计页定位告警。
 */
export function BlockedAlertBanner({ chunks }: { chunks: readonly BlockedChunk[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  if (chunks.length === 0) return null;

  const counts = new Map<VerifyReason, number>();
  for (const chunk of chunks) counts.set(chunk.reason, (counts.get(chunk.reason) ?? 0) + 1);

  return (
    <section
      role="alert"
      aria-live="assertive"
      className="overflow-hidden rounded-2xl border-2 border-alert-500 bg-alert-50 text-alert-700 shadow-sm"
    >
      <div className="flex flex-wrap items-start gap-4 px-4 py-4 sm:px-5">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-alert-500 text-white">
          <ShieldAlert aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-bold">
            防投毒拦截 · 已阻止 <span className="font-mono text-xl">{chunks.length}</span> 条异常切片进入回答
          </p>
          <p className="mt-0.5 text-sm">
            可信模式在生成前逐切片核验 SHA-256、审核状态与版本；以下切片已被拦截，并已写入链上告警。
          </p>
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="拦截原因统计">
            {[...counts.entries()].map(([reason, count]) => {
              const meta = REASON_META[reason];
              return (
                <li
                  key={reason}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE_STYLES[meta.tone].pill}`}
                >
                  {meta.label}
                  <span className="font-mono">×{count}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-alert-500 bg-surface px-3 py-2 text-sm font-semibold hover:bg-alert-50"
        >
          {open ? '收起被拦切片' : '展开被拦切片与告警交易'}
          <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {open && (
        <ul id={panelId} className="space-y-3 border-t border-alert-200 bg-surface/70 px-4 py-4 sm:px-5">
          {chunks.map((chunk) => {
            const meta = REASON_META[chunk.reason];
            return (
              <li key={chunk.chunk_id} className="rounded-xl border border-alert-200 bg-surface p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE_STYLES[meta.tone].pill}`}>
                    {meta.label}
                  </span>
                  <span className="text-xs font-semibold text-muted">{meta.attack}</span>
                  <span className="font-mono text-[11px] break-all text-muted">
                    {chunk.doc_id} · {chunk.chunk_id}
                  </span>
                  <span className="ml-auto font-mono text-xs text-muted">相似度 {chunk.score.toFixed(4)}</span>
                </div>

                <p className="mt-2 rounded-lg bg-alert-50/60 px-3 py-2 text-sm leading-relaxed break-words">
                  {chunk.text_preview || '（无可展示的切片预览）'}
                </p>

                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                  <dt className="text-muted">链上期望哈希</dt>
                  <dd className="font-mono break-all" title={chunk.expected_hash ?? undefined}>
                    {chunk.expected_hash ? shortHash(chunk.expected_hash, 12, 8) : '未登记（链上无对应哈希）'}
                  </dd>
                  <dt className="text-muted">检索实际哈希</dt>
                  <dd className="font-mono break-all" title={chunk.observed_hash ?? undefined}>
                    {shortHash(chunk.observed_hash, 12, 8)}
                  </dd>
                </dl>

                <div className="mt-2">
                  {chunk.alert_tx_id ? (
                    <Link
                      to={auditAlertHref(chunk.alert_tx_id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-alert-200 bg-alert-50 px-2.5 py-1.5 text-xs font-semibold text-alert-700 hover:bg-alert-50/70"
                    >
                      告警已上链 · TxID <span className="font-mono">{shortHash(chunk.alert_tx_id)}</span>
                      <ExternalLink aria-hidden="true" className="size-3.5" />
                    </Link>
                  ) : (
                    <span className="text-xs font-semibold text-muted">告警交易暂未返回</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
