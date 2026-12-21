import { Ban, Check, ChevronDown, CircleCheck, CircleX, History, ThumbsDown, X } from 'lucide-react';
import { useId, useState } from 'react';
import { ORGANIZATIONS } from '../../config/orgs';
import { merkleRoot } from '../../lib/crypto';
import { formatDateTime, shortHash } from '../../lib/format';
import {
  ACTION_LABELS,
  actionPermission,
  domainLabel,
  permissionHint,
  type GovernanceAction,
} from '../../lib/governance';
import type { DocumentRecord, DocumentSummary, OrgId } from '../../types/api';
import { OrgChip, StatusBadge } from '../ui/Badges';
import { ErrorPanel, LoadingBlock } from '../ui/Feedback';
import { EndorsementProgress } from './EndorsementProgress';

const ACTION_STYLES: Readonly<Record<GovernanceAction, string>> = {
  approve: 'border-brand-600 bg-brand-600 text-white hover:bg-brand-700',
  reject: 'border-alert-200 bg-surface text-alert-700 hover:bg-alert-50',
  revoke: 'border-line bg-surface text-ink hover:bg-canvas',
};

const ACTION_ICONS = { approve: Check, reject: ThumbsDown, revoke: Ban } as const;

const NOTE_PLACEHOLDER: Readonly<Record<Exclude<GovernanceAction, 'approve'>, string>> = {
  reject: '驳回原因，例如：引用资料来源不明',
  revoke: '吊销原因，例如：发现错误条目，吊销该版本',
};

function localMerkleMatches(record: DocumentRecord): boolean {
  try {
    return merkleRoot(record.chunk_hashes) === record.merkle_root;
  } catch {
    return false;
  }
}

function RecordDetail({ record }: { record: DocumentRecord }) {
  const consistent = localMerkleMatches(record);
  const votes = [
    ...record.approvals.map((vote) => ({ ...vote, kind: 'approve' as const })),
    ...record.rejections.map((vote) => ({ ...vote, kind: 'reject' as const })),
  ].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section aria-label="链上存证">
        <h4 className="text-sm font-semibold">链上存证</h4>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted">最新交易</dt>
          <dd className="font-mono text-xs break-all">{record.tx_id}</dd>
          <dt className="text-muted">区块</dt>
          <dd className="font-mono">#{record.block_number}</dd>
          <dt className="text-muted">提交机构</dt>
          <dd>
            {ORGANIZATIONS[record.author_org].display_name} <span className="font-mono text-xs text-muted">{record.author_msp_id}</span>
          </dd>
          <dt className="text-muted">机构签名</dt>
          <dd className="font-mono text-xs break-all" title={record.author_signature}>
            {shortHash(record.author_signature, 18, 8)}
          </dd>
          <dt className="text-muted">Merkle 根</dt>
          <dd className="font-mono text-xs break-all">{record.merkle_root}</dd>
          <dt className="text-muted">本地复算</dt>
          <dd className={`flex items-center gap-1 text-xs font-semibold ${consistent ? 'text-brand-700' : 'text-alert-700'}`}>
            {consistent ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
            {consistent ? '与链上 Merkle 根一致' : '与链上 Merkle 根不一致'}
          </dd>
          <dt className="text-muted">登记 / 更新</dt>
          <dd>
            {formatDateTime(record.created_at)} / {formatDateTime(record.updated_at)}
          </dd>
        </dl>
      </section>

      <section aria-label="审核记录与切片哈希" className="min-w-0">
        <h4 className="text-sm font-semibold">背书与审核记录</h4>
        {votes.length === 0 ? (
          <p className="mt-2 text-sm text-muted">尚无机构投票。</p>
        ) : (
          <ol className="mt-2 space-y-1.5">
            {votes.map((vote) => (
              <li key={`${vote.kind}-${vote.org_id}-${vote.timestamp}`} className="flex items-start gap-2 text-sm">
                {vote.kind === 'approve' ? (
                  <CircleCheck aria-label="赞成" className="mt-0.5 size-4 shrink-0 text-brand-600" />
                ) : (
                  <CircleX aria-label="驳回或吊销" className="mt-0.5 size-4 shrink-0 text-alert-500" />
                )}
                <span className="min-w-0">
                  <OrgChip orgId={vote.org_id} /> <span className="text-xs text-muted">{formatDateTime(vote.timestamp)}</span>
                  {(vote.comment ?? vote.reason) && <span className="block text-muted">{vote.comment ?? vote.reason}</span>}
                </span>
              </li>
            ))}
          </ol>
        )}

        <h4 className="mt-4 text-sm font-semibold">切片 SHA-256（{record.chunk_count}）</h4>
        <ol className="mt-2 max-h-44 space-y-1 overflow-y-auto pr-1">
          {record.chunk_hashes.map((hash, index) => (
            <li key={`${index}-${hash}`} className="flex gap-2 rounded-lg bg-surface px-2.5 py-1.5 font-mono text-xs">
              <span className="text-muted">#{index}</span>
              <span className="min-w-0 break-all">{hash}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

export interface DocumentRowProps {
  doc: DocumentSummary;
  /** 当前版本的完整链上记录；undefined 表示仍在加载。 */
  record: DocumentRecord | null | undefined;
  recordError?: unknown;
  orgId: OrgId;
  expanded: boolean;
  onToggle: () => void;
  busyAction: GovernanceAction | null;
  onAction: (action: GovernanceAction, note: string) => void;
  /** 打开版本溯源与哈希核验弹窗。 */
  onTrace: () => void;
}

/** 文档列表中的一行：背书进度、按当前机构身份启用的批准 / 驳回 / 吊销操作与链上详情。 */
export function DocumentRow({ doc, record, recordError, orgId, expanded, onToggle, busyAction, onAction, onTrace }: DocumentRowProps) {
  const id = useId();
  const [noteAction, setNoteAction] = useState<Exclude<GovernanceAction, 'approve'> | null>(null);
  const [note, setNote] = useState('');
  const votable = record ? { ...record, status: doc.status } : doc;
  const hint = permissionHint(votable, orgId);
  const busy = busyAction !== null;

  const trigger = (action: GovernanceAction) => {
    if (action === 'approve') {
      onAction('approve', `${ORGANIZATIONS[orgId].alias}跨机构背书通过`);
      return;
    }
    setNote('');
    setNoteAction(action);
  };

  return (
    <li className="rounded-2xl border border-line bg-surface">
      <div className="p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-controls={`${id}-detail`}
              className="group inline-flex min-w-0 cursor-pointer items-center gap-1 text-left font-semibold hover:text-brand-700"
            >
              <span className="truncate">{doc.title}</span>
              <ChevronDown aria-hidden="true" className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
            <StatusBadge status={doc.status} />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
            <span className="font-mono">
              {doc.doc_id} · v{doc.version}
            </span>
            <span>{domainLabel(doc.domain)}</span>
            <span className="inline-flex items-center gap-1">
              提交方 <OrgChip orgId={doc.author_org} />
            </span>
            <span>{formatDateTime(doc.updated_at)}</span>
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="w-full sm:w-64">
            <EndorsementProgress
              required={doc.required_approvals}
              approvalCount={doc.approval_count}
              approvers={record?.approvals.map((vote) => vote.org_id)}
              status={doc.status}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={onTrace}
              title="查看版本演进并核对切片哈希与 Merkle 根"
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm font-semibold hover:bg-canvas"
            >
              <History aria-hidden="true" className="size-4" />
              溯源
            </button>
            {(['approve', 'reject', 'revoke'] as const).map((action) => {
              const permission = actionPermission(action, votable, orgId);
              const Icon = ACTION_ICONS[action];
              return (
                <button
                  key={action}
                  type="button"
                  disabled={!permission.allowed || busy}
                  title={permission.reason ?? `以 ${ORGANIZATIONS[orgId].label} 身份${ACTION_LABELS[action]}`}
                  onClick={() => trigger(action)}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-35 ${ACTION_STYLES[action]}`}
                >
                  <Icon aria-hidden="true" className="size-4" />
                  {busyAction === action ? `${ACTION_LABELS[action]}中…` : ACTION_LABELS[action]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {hint && <p className="-mt-2 px-4 pb-3 text-xs text-muted">{hint}</p>}

      {noteAction && (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line-soft px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            onAction(noteAction, note.trim());
            setNoteAction(null);
          }}
        >
          <label htmlFor={`${id}-note`} className="text-sm font-medium">
            {ACTION_LABELS[noteAction]}原因
          </label>
          <input
            id={`${id}-note`}
            autoFocus
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={NOTE_PLACEHOLDER[noteAction]}
            className="min-w-0 flex-1 rounded-lg border border-line px-3 py-1.5 text-sm"
          />
          <button
            type="submit"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-semibold ${ACTION_STYLES[noteAction]}`}
          >
            确认{ACTION_LABELS[noteAction]}
          </button>
          <button
            type="button"
            onClick={() => setNoteAction(null)}
            aria-label="取消"
            className="grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-canvas"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </form>
      )}

      {expanded && (
        <div id={`${id}-detail`} className="rounded-b-2xl border-t border-line-soft bg-canvas/60 p-4">
          {record ? (
            <RecordDetail record={record} />
          ) : recordError !== undefined ? (
            <ErrorPanel error={recordError} title="链上记录读取失败" />
          ) : (
            <LoadingBlock label="正在读取链上记录…" className="py-4" />
          )}
        </div>
      )}
    </li>
  );
}
