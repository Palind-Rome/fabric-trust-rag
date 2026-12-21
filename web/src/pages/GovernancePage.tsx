import { ClipboardCheck, RefreshCw } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { ContributionForm } from '../components/governance/ContributionForm';
import { DocumentHistoryModal } from '../components/DocumentHistoryModal';
import { DocumentRow } from '../components/governance/DocumentRow';
import { DataSourceTag } from '../components/ui/Badges';
import { ErrorPanel, LoadingBlock, Notice, type NoticeTone } from '../components/ui/Feedback';
import { ORGANIZATIONS, ROLE_LABELS, hasRole } from '../config/orgs';
import { useSession } from '../context/session';
import { useApiQuery } from '../hooks/useApiQuery';
import { shortHash } from '../lib/format';
import { ACTION_LABELS, STATUS_META, latestPerVersion, type GovernanceAction } from '../lib/governance';
import { describeError } from '../services/errors';
import type { DocumentRecord, DocumentStatus, DocumentSummary, OrgRole } from '../types/api';

type StatusFilter = DocumentStatus | 'ALL';

const FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'ALL', label: '全部' },
  { value: 'PENDING', label: STATUS_META.PENDING.label },
  { value: 'APPROVED', label: STATUS_META.APPROVED.label },
  { value: 'REJECTED', label: STATUS_META.REJECTED.label },
  { value: 'REVOKED', label: STATUS_META.REVOKED.label },
];

const ROLES: readonly OrgRole[] = ['contributor', 'reviewer', 'auditor'];

type RecordEntry = { record: DocumentRecord | null; error?: undefined } | { record?: undefined; error: unknown };

/** 多机构知识贡献 & 背书审核工作台（#23）。 */
export function GovernancePage() {
  const { api, orgId, org } = useSession();
  const [filter, setFilter] = useState<StatusFilter>('ALL');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ docId: string; action: GovernanceAction } | null>(null);
  const [feedback, setFeedback] = useState<{ tone: NoticeTone; message: ReactNode } | null>(null);
  const [traceDocId, setTraceDocId] = useState<string | null>(null);

  const list = useApiQuery(`governance:${filter}`, (client) =>
    client.listDocuments({ status: filter === 'ALL' ? undefined : filter, limit: 50 }),
  );
  const items = useMemo(
    () => [...(list.data?.items ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [list.data],
  );

  // 列表只有摘要；逐个读取当前版本的完整链上记录，用于展示背书机构与判断「是否已投票」
  const recordsKey = items.length ? `records:${items.map((doc) => `${doc.doc_id}@${doc.version}@${doc.updated_at}`).join(',')}` : null;
  const records = useApiQuery(recordsKey, async (client) => {
    const entries = await Promise.all(
      items.map(async (doc): Promise<[string, RecordEntry]> => {
        try {
          const history = await client.documentHistory(doc.doc_id);
          return [doc.doc_id, { record: latestPerVersion(history.versions).find((version) => version.version === doc.version) ?? null }];
        } catch (error) {
          return [doc.doc_id, { error }];
        }
      }),
    );
    return new Map(entries);
  });

  async function runAction(doc: DocumentSummary, action: GovernanceAction, note: string) {
    setBusy({ docId: doc.doc_id, action });
    setFeedback(null);
    const label = ACTION_LABELS[action];
    try {
      const body =
        action === 'approve' ? { version: doc.version, comment: note || null } : { version: doc.version, reason: note || null };
      const result =
        action === 'approve'
          ? await api.approveDocument(doc.doc_id, body)
          : action === 'reject'
            ? await api.rejectDocument(doc.doc_id, body)
            : await api.revokeDocument(doc.doc_id, body);
      const { document } = result;
      setFeedback({
        tone: 'ok',
        message: (
          <>
            {org.label} {label}《{document.title}》v{document.version} 成功：交易{' '}
            <span className="font-mono" title={result.tx_id}>
              {shortHash(result.tx_id)}
            </span>{' '}
            已写入区块 #{result.block_number}，背书 {document.approvals.length}/{document.required_approvals}，状态「
            {STATUS_META[document.status].label}」。
          </>
        ),
      });
      list.reload();
    } catch (error) {
      setFeedback({ tone: 'alert', message: `${label}失败：${describeError(error)}` });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-night-800 text-brand-300">
          <ClipboardCheck aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">知识治理</h1>
          <p className="mt-1.5 max-w-3xl text-muted">
            机构 A 上传 → 切片哈希与 Merkle 根上链 → 机构 B、C 跨机构背书，达到 k-of-n 门槛后自动批准；全过程上链留痕。
          </p>
        </div>
        <section aria-label="当前身份权限" className="rounded-2xl border border-line bg-surface px-4 py-3">
          <p className="text-xs text-muted">
            当前身份 <span className="font-semibold text-ink">{ORGANIZATIONS[orgId].display_name}</span>
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {ROLES.map((role) => {
              const granted = hasRole(orgId, role);
              return (
                <li
                  key={role}
                  className={`rounded-md px-2 py-0.5 text-xs font-semibold ${granted ? 'bg-brand-50 text-brand-700' : 'bg-canvas text-muted line-through'}`}
                >
                  {ROLE_LABELS[role]}
                  <span className="sr-only">{granted ? '（具备）' : '（不具备）'}</span>
                </li>
              );
            })}
          </ul>
        </section>
      </header>

      <div className="mt-6 grid gap-6 xl:grid-cols-[24rem_minmax(0,1fr)]">
        <ContributionForm
          onSubmitted={(response) => {
            setFilter('ALL');
            setExpanded(response.doc_id);
            list.reload();
          }}
        />

        <section aria-labelledby="documents-title" className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 id="documents-title" className="text-lg font-bold">
                知识文档与背书进度
              </h2>
              <DataSourceTag source={list.data?.data_source} />
            </div>
            <div className="flex items-center gap-2">
              <div role="group" aria-label="按状态筛选" className="inline-flex flex-wrap rounded-xl border border-line bg-surface p-1">
                {FILTERS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={filter === option.value}
                    onClick={() => setFilter(option.value)}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-sm font-medium ${
                      filter === option.value ? 'bg-night-800 text-white' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={list.reload}
                aria-label="刷新文档列表"
                className="grid size-9 cursor-pointer place-items-center rounded-lg border border-line bg-surface hover:bg-canvas"
              >
                <RefreshCw aria-hidden="true" className={`size-4 ${list.loading && list.data ? 'motion-safe:animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div aria-live="polite" className="mt-3 empty:hidden">
            {feedback && <Notice tone={feedback.tone}>{feedback.message}</Notice>}
          </div>

          {list.error !== undefined && (
            <div className="mt-3">
              <ErrorPanel error={list.error} onRetry={list.reload} title="文档列表加载失败" />
            </div>
          )}

          {!list.data ? (
            list.error === undefined && <LoadingBlock label="正在读取链上知识文档…" />
          ) : items.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">
              该状态下暂无文档。
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {items.map((doc) => {
                const entry = records.data?.get(doc.doc_id);
                return (
                  <DocumentRow
                    key={doc.doc_id}
                    doc={doc}
                    record={entry?.record}
                    recordError={entry?.error ?? (records.data ? undefined : records.error)}
                    orgId={orgId}
                    expanded={expanded === doc.doc_id}
                    onToggle={() => setExpanded((current) => (current === doc.doc_id ? null : doc.doc_id))}
                    busyAction={busy?.docId === doc.doc_id ? busy.action : null}
                    onAction={(action, note) => void runAction(doc, action, note)}
                    onTrace={() => setTraceDocId(doc.doc_id)}
                  />
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <DocumentHistoryModal docId={traceDocId} onClose={() => setTraceDocId(null)} />
    </div>
  );
}
