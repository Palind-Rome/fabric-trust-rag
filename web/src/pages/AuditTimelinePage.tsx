import { Crosshair, FileSearch, RefreshCw, ScrollText, Search } from 'lucide-react';
import { useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AlertCard } from '../components/audit/AlertCard';
import { DocumentHistoryModal, type HistoryFocus } from '../components/DocumentHistoryModal';
import { DataSourceTag, StatusBadge } from '../components/ui/Badges';
import { ErrorPanel, LoadingBlock } from '../components/ui/Feedback';
import { TONE_STYLES } from '../components/ui/tone';
import { useApiQuery } from '../hooks/useApiQuery';
import { AUDIT_TX_PARAM, REASON_META, findAlertByTx } from '../lib/audit';
import { formatDateTime } from '../lib/format';
import type { AlertRecord, VerifyReason } from '../types/api';
import { ExperimentMetricsSection } from './DashboardPage';

const REFRESH_MS = 10_000;

type ReasonFilter = VerifyReason | 'ALL';

/** 审计与实验大屏：链上投毒告警时间线、文档版本溯源与哈希核验（#24），实验指标区域由 #27 实现。 */
export function AuditTimelinePage() {
  const searchId = useId();
  const alerts = useApiQuery('audit-alerts', (api) => api.listAlerts(), { refreshMs: REFRESH_MS });
  const documents = useApiQuery('audit-documents', (api) => api.listDocuments({ limit: 100 }));
  const [filter, setFilter] = useState<ReasonFilter>('ALL');
  const [search, setSearch] = useState('');
  const [trace, setTrace] = useState<{ docId: string; focus: HistoryFocus | null } | null>(null);
  // 问答结果里被拦截的切片带 `alert_tx_id`，通过 `/audit?tx=<alert_tx_id>` 定位到 `tx_id` 相同的告警。
  const [searchParams, setSearchParams] = useSearchParams();
  const focusTx = searchParams.get(AUDIT_TX_PARAM)?.trim() ?? '';

  const items = alerts.data?.items ?? [];
  const counts = new Map<VerifyReason, number>();
  for (const alert of items) counts.set(alert.reason, (counts.get(alert.reason) ?? 0) + 1);
  const visible = filter === 'ALL' ? items : items.filter((alert) => alert.reason === filter);
  const focused = focusTx ? findAlertByTx(items, focusTx) : undefined;

  const clearFocus = () => {
    const next = new URLSearchParams(searchParams);
    next.delete(AUDIT_TX_PARAM);
    setSearchParams(next, { replace: true });
  };

  const keyword = search.trim().toLowerCase();
  const docs = [...(documents.data?.items ?? [])]
    .filter((doc) => !keyword || doc.title.toLowerCase().includes(keyword) || doc.doc_id.toLowerCase().includes(keyword))
    .sort((a, b) => b.version - a.version || b.updated_at.localeCompare(a.updated_at));

  const filterButton = (value: ReasonFilter, label: string, count: number) => (
    <button
      key={value}
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(value)}
      className={`cursor-pointer rounded-lg px-2.5 py-1 text-sm font-medium ${
        filter === value ? 'bg-night-800 text-white' : 'border border-line bg-surface text-muted hover:text-ink'
      }`}
    >
      {label} <span className="font-mono text-xs">{count}</span>
    </button>
  );

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-night-800 text-brand-300">
          <ScrollText aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">审计与实验大屏</h1>
          <p className="mt-1.5 max-w-3xl text-muted">
            每一次检索期拦截都以告警交易写入账本；任何文档都可以回溯版本演进，并逐切片核对 SHA-256 与 Merkle 根。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <DataSourceTag source={alerts.data?.data_source} />
          <button
            type="button"
            onClick={() => {
              alerts.reload();
              documents.reload();
            }}
            aria-label="立即刷新"
            className="grid size-9 cursor-pointer place-items-center rounded-lg border border-line bg-surface hover:bg-canvas"
          >
            <RefreshCw aria-hidden="true" className={`size-4 ${alerts.loading && alerts.data ? 'motion-safe:animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="timeline-title" className="min-w-0">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="timeline-title" className="text-lg font-bold">
                链上投毒告警时间线
              </h2>
              <p className="text-sm text-muted">
                共 {items.length} 条，按时间倒序{items[0] && `，最近一次 ${formatDateTime(items[0].timestamp)}`}；每 10 秒自动刷新
              </p>
            </div>
            <div role="group" aria-label="按告警原因筛选" className="flex flex-wrap gap-1.5">
              {filterButton('ALL', '全部', items.length)}
              {[...counts.entries()].map(([reason, count]) => filterButton(reason, REASON_META[reason].attack, count))}
            </div>
          </div>

          {focusTx && alerts.data && (
            <TxFocusBanner
              txId={focusTx}
              alert={focused}
              hiddenByFilter={focused !== undefined && !visible.includes(focused)}
              onShowAll={() => setFilter('ALL')}
              onClear={clearFocus}
            />
          )}

          {alerts.error !== undefined && (
            <div className="mt-4">
              <ErrorPanel error={alerts.error} onRetry={alerts.reload} title={alerts.data ? '刷新失败，当前显示上一次的数据' : '告警加载失败'} />
            </div>
          )}

          {!alerts.data ? (
            alerts.error === undefined && <LoadingBlock label="正在读取链上告警…" />
          ) : visible.length === 0 ? (
            <p className="mt-4 rounded-2xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">
              暂无告警：可信 RAG 尚未拦截到异常切片。
            </p>
          ) : (
            <ol className="mt-4 space-y-4 border-l-2 border-line-soft pl-5">
              {visible.map((alert) => (
                <li key={alert.alert_id} className="relative">
                  <span aria-hidden="true" className="absolute top-5 -left-[27px] size-3 rounded-full border-2 border-canvas bg-alert-500" />
                  <AlertCard
                    alert={alert}
                    focused={alert.alert_id === focused?.alert_id}
                    onTrace={() =>
                      setTrace({
                        docId: alert.doc_id,
                        focus: {
                          alertId: alert.alert_id,
                          version: alert.version,
                          chunkIndex: alert.chunk_index,
                          reason: alert.reason,
                          observedHash: alert.observed_hash,
                        },
                      })
                    }
                  />
                </li>
              ))}
            </ol>
          )}
        </section>

        <aside aria-labelledby="trace-title" className="min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5">
          <h2 id="trace-title" className="flex items-center gap-2 text-lg font-bold">
            <FileSearch aria-hidden="true" className="size-5 text-brand-600" />
            文档溯源
          </h2>
          <p className="mt-0.5 text-sm text-muted">选择任意文档，查看版本演进并核对切片哈希与 Merkle 根。</p>
          <div className="relative mt-3">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <label htmlFor={searchId} className="sr-only">
              搜索文档
            </label>
            <input
              id={searchId}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="按标题或文档 ID 搜索"
              className="w-full rounded-lg border border-line bg-surface py-2 pr-3 pl-9 text-sm"
            />
          </div>

          {documents.error !== undefined && !documents.data ? (
            <div className="mt-3">
              <ErrorPanel error={documents.error} onRetry={documents.reload} />
            </div>
          ) : !documents.data ? (
            <LoadingBlock />
          ) : docs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">没有匹配的文档。</p>
          ) : (
            <ul className="mt-3 max-h-[36rem] space-y-1.5 overflow-y-auto pr-1">
              {docs.map((doc) => (
                <li key={doc.doc_id}>
                  <button
                    type="button"
                    onClick={() => setTrace({ docId: doc.doc_id, focus: null })}
                    className="w-full cursor-pointer rounded-xl border border-transparent bg-canvas px-3 py-2 text-left hover:border-line"
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 font-semibold">{doc.title}</span>
                      <StatusBadge status={doc.status} />
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                      <span className="font-mono">
                        {doc.doc_id} · v{doc.version}
                      </span>
                      {doc.version > 1 && <span className="rounded bg-info-50 px-1.5 font-semibold text-info-700">{doc.version} 个版本</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      <div className="mt-8">
        <ExperimentMetricsSection />
      </div>

      <DocumentHistoryModal docId={trace?.docId ?? null} focus={trace?.focus ?? null} onClose={() => setTrace(null)} />
    </div>
  );
}

/** `?tx=` 定位结果：找到时说明定位到的切片，找不到时明确告知并等待自动刷新读到。 */
function TxFocusBanner({
  txId,
  alert,
  hiddenByFilter,
  onShowAll,
  onClear,
}: {
  txId: string;
  alert: AlertRecord | undefined;
  hiddenByFilter: boolean;
  onShowAll: () => void;
  onClear: () => void;
}) {
  const tone = alert && !hiddenByFilter ? 'info' : 'warn';
  const action = 'cursor-pointer rounded-lg border border-current/25 bg-surface px-2.5 py-1 text-sm font-semibold hover:bg-canvas';
  return (
    <div role="status" className={`mt-4 flex flex-wrap items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${TONE_STYLES[tone].banner}`}>
      <Crosshair aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        {alert ? (
          <>
            <p className="font-semibold">
              已定位告警交易 <code className="font-mono font-normal break-all">{alert.tx_id}</code>
            </p>
            <p className="mt-0.5">
              被拦截切片 <span className="font-mono">{`${alert.doc_id}#v${alert.version}#${alert.chunk_index}`}</span>
              {hiddenByFilter ? '，但它被当前的告警原因筛选隐藏了。' : '，已在下方时间线中高亮。'}
            </p>
          </>
        ) : (
          <>
            <p className="font-semibold">
              当前告警列表中没有交易 <code className="font-mono font-normal break-all">{txId}</code>
            </p>
            <p className="mt-0.5">告警上链和读回可能稍有延迟；页面每 10 秒自动刷新，读到后会自动定位。若一直没有出现，请核对交易 ID 是否来自本环境。</p>
          </>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        {hiddenByFilter && (
          <button type="button" onClick={onShowAll} className={action}>
            显示全部
          </button>
        )}
        <button type="button" onClick={onClear} className={action}>
          取消定位
        </button>
      </div>
    </div>
  );
}
