import { ArrowRight, CircleCheck, CircleX, ShieldAlert, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { latestPerVersion } from '../lib/governance';
import { useApiQuery } from '../hooks/useApiQuery';
import { CHUNK_CHANGE_LABELS, REASON_META, compareVersions } from '../lib/audit';
import { hashText, merkleRoot } from '../lib/crypto';
import { formatDateTime } from '../lib/format';
import { ApiError } from '../services/errors';
import type { DocumentHistoryResponse, DocumentRecord, VerifyReason } from '../types/api';
import { HashCompare } from './audit/HashCompare';
import { MerkleProofView } from './audit/MerkleProofView';
import { OrgChip, StatusBadge } from './ui/Badges';
import { ErrorPanel, LoadingBlock } from './ui/Feedback';

/** 从告警打开时需要重点核对的切片。 */
export interface HistoryFocus {
  alertId: string;
  version: number;
  chunkIndex: number;
  reason: VerifyReason;
  observedHash: string;
}

const CHANGE_STYLES = {
  initial: 'bg-canvas text-muted',
  unchanged: 'bg-canvas text-muted',
  modified: 'bg-warn-50 text-warn-700',
  added: 'bg-info-50 text-info-700',
} as const;

function safeRoot(hashes: readonly string[]): string | null {
  try {
    return merkleRoot(hashes);
  } catch {
    return null;
  }
}

function FocusBanner({ focus, versions }: { focus: HistoryFocus; versions: readonly DocumentRecord[] }) {
  const meta = REASON_META[focus.reason];
  const record = versions.find((version) => version.version === focus.version);
  const expected = record?.chunk_hashes[focus.chunkIndex] ?? '';
  const explanation = !record
    ? `链上没有 v${focus.version} 的登记记录，该切片无法与任何链上哈希对应。`
    : !expected
      ? `v${focus.version} 只登记了 ${record.chunk_count} 个切片，告警中的切片序号超出范围。`
      : meta.description;

  return (
    <section aria-label="告警核对" className="rounded-2xl border border-alert-200 bg-alert-50/60 p-4">
      <p className="flex flex-wrap items-center gap-2 font-semibold text-alert-700">
        <ShieldAlert aria-hidden="true" className="size-5" />
        告警核对：v{focus.version} 切片 #{focus.chunkIndex} · {meta.attack}
        <span className="font-mono text-xs font-normal">{focus.alertId}</span>
      </p>
      <p className="mt-1 text-sm text-alert-700">{explanation}</p>
      <div className="mt-3">
        <HashCompare expected={expected} observed={focus.observedHash} observedLabel="告警中检索到的切片 SHA-256" />
      </div>
    </section>
  );
}

function VersionChain({
  versions,
  selected,
  onSelect,
}: {
  versions: readonly DocumentRecord[];
  selected: number;
  onSelect: (version: number) => void;
}) {
  return (
    <ol aria-label="版本演进" className="flex flex-wrap items-stretch gap-2">
      {versions.map((record, index) => (
        <li key={record.version} className="flex items-center gap-2">
          {index > 0 && <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-muted" />}
          <button
            type="button"
            aria-pressed={record.version === selected}
            onClick={() => onSelect(record.version)}
            className={`cursor-pointer rounded-xl border px-3 py-2 text-left ${
              record.version === selected ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-100' : 'border-line bg-surface hover:bg-canvas'
            }`}
          >
            <span className="flex items-center gap-2">
              <span className="font-mono font-bold">v{record.version}</span>
              <StatusBadge status={record.status} />
            </span>
            <span className="mt-1 block text-xs text-muted">
              {record.chunk_count} 个切片 · 最近交易区块 #{record.block_number} · {formatDateTime(record.updated_at)}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function TextChecker({ expected, chunkIndex }: { expected: string; chunkIndex: number }) {
  const id = useId();
  const [text, setText] = useState('');
  const computed = text.trim() ? hashText(text) : '';

  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold">
        原文核验：切片 #{chunkIndex}
      </label>
      <p className="mt-0.5 text-xs text-muted">粘贴切片原文，浏览器按后端相同规则规范化并计算 SHA-256，与链上登记值比对。</p>
      <textarea
        id={id}
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="在此粘贴切片原文"
        className="mt-2 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm"
      />
      {computed && (
        <div className="mt-2" aria-live="polite">
          <HashCompare expected={expected} observed={computed} observedLabel="粘贴原文计算出的 SHA-256" />
        </div>
      )}
    </div>
  );
}

function HistoryContent({ history, focus }: { history: DocumentHistoryResponse; focus: HistoryFocus | null }) {
  const versions = latestPerVersion(history.versions);
  const latest = versions[versions.length - 1];
  const [selected, setSelected] = useState(
    focus && versions.some((record) => record.version === focus.version) ? focus.version : latest.version,
  );
  const [chunk, setChunk] = useState(focus?.chunkIndex ?? 0);
  const record = versions.find((item) => item.version === selected) ?? latest;
  const previous = versions.filter((item) => item.version < record.version).at(-1);
  const { changes, removed } = compareVersions(previous, record);
  const chunkIndex = Math.min(chunk, record.chunk_count - 1);
  const rootMatches = safeRoot(record.chunk_hashes) === record.merkle_root;
  const focusChunk = focus && focus.version === record.version ? focus.chunkIndex : null;

  return (
    <div className="space-y-5">
      {focus && <FocusBanner focus={focus} versions={versions} />}

      <section aria-label="版本演进">
        <h3 className="text-sm font-semibold">版本演进</h3>
        <div className="mt-2">
          <VersionChain
            versions={versions}
            selected={record.version}
            onSelect={(version) => {
              setSelected(version);
              setChunk(0);
            }}
          />
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section aria-label={`v${record.version} 链上记录`} className="min-w-0 space-y-3">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted">提交机构</dt>
            <dd>
              <OrgChip orgId={record.author_org} detail />
            </dd>
            <dt className="text-muted">背书机构</dt>
            <dd className="flex flex-wrap gap-2">
              {record.approvals.length ? record.approvals.map((vote) => <OrgChip key={vote.org_id} orgId={vote.org_id} />) : '—'}
              <span className="text-xs text-muted">
                （{record.approvals.length}/{record.required_approvals}）
              </span>
            </dd>
            <dt className="text-muted">最新交易</dt>
            <dd className="font-mono text-xs break-all">{record.tx_id}</dd>
            <dt className="text-muted">Merkle 根</dt>
            <dd className="font-mono text-xs break-all">{record.merkle_root}</dd>
            <dt className="text-muted">本地复算</dt>
            <dd className={`flex items-center gap-1 text-xs font-semibold ${rootMatches ? 'text-brand-700' : 'text-alert-700'}`}>
              {rootMatches ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
              {rootMatches ? '按全部切片哈希复算的 Merkle 根与链上一致' : '复算的 Merkle 根与链上不一致'}
            </dd>
          </dl>

          <div>
            <h3 className="text-sm font-semibold">
              切片 SHA-256
              {previous && (
                <span className="ml-2 text-xs font-normal text-muted">
                  对比 v{previous.version}
                  {removed > 0 && `，删去 ${removed} 个切片`}
                </span>
              )}
            </h3>
            <ul className="mt-2 space-y-1">
              {record.chunk_hashes.map((hash, index) => (
                <li key={`${index}-${hash}`}>
                  <button
                    type="button"
                    aria-pressed={index === chunkIndex}
                    onClick={() => setChunk(index)}
                    className={`flex w-full cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                      index === chunkIndex ? 'border-brand-500 bg-brand-50' : 'border-transparent bg-canvas hover:border-line'
                    }`}
                  >
                    <span className="font-mono text-muted">#{index}</span>
                    <span className="min-w-0 flex-1 font-mono break-all">{hash}</span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <span className={`rounded px-1.5 py-0.5 font-semibold ${CHANGE_STYLES[changes[index]]}`}>
                        {CHUNK_CHANGE_LABELS[changes[index]]}
                      </span>
                      {focusChunk === index && <span className="rounded bg-alert-50 px-1.5 py-0.5 font-semibold text-alert-700">告警切片</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-label="切片核验" className="min-w-0 space-y-5">
          <div>
            <h3 className="text-sm font-semibold">Merkle 证明路径：切片 #{chunkIndex}</h3>
            <div className="mt-2">
              <MerkleProofView chunkHashes={record.chunk_hashes} chunkIndex={chunkIndex} merkleRoot={record.merkle_root} />
            </div>
          </div>
          <TextChecker key={`${record.version}-${chunkIndex}`} expected={record.chunk_hashes[chunkIndex]} chunkIndex={chunkIndex} />
        </section>
      </div>

      <p className="text-xs text-muted">
        提示：链上只保存切片哈希，不保存原文；核验以链上哈希为准，原文由核验人提供。
      </p>
    </div>
  );
}

/** 文档版本溯源弹窗：版本演进链、逐切片 SHA-256、Merkle 根与证明路径核验（#24）。 */
export function DocumentHistoryModal({
  docId,
  focus = null,
  onClose,
}: {
  /** 为 null 时关闭弹窗。 */
  docId: string | null;
  focus?: HistoryFocus | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const history = useApiQuery(docId ? `history:${docId}` : null, (api) => api.documentHistory(docId ?? ''));
  const data = history.data?.doc_id === docId ? history.data : undefined;
  const notFound = history.error instanceof ApiError && history.error.code === 'NOT_FOUND';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (docId && !dialog.open) dialog.showModal();
    if (!docId && dialog.open) dialog.close();
  }, [docId]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto max-h-[92vh] w-[min(68rem,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-night-950/60"
    >
      {docId && (
        <div className="max-h-[92vh] overflow-y-auto p-5 sm:p-6">
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs text-muted">文档版本溯源与哈希核验</p>
              <h2 id={titleId} className="text-xl font-bold">
                {data ? data.versions[data.versions.length - 1].title : docId}
              </h2>
              <p className="font-mono text-xs break-all text-muted">{docId}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-line hover:bg-canvas"
            >
              <X aria-hidden="true" className="size-5" />
            </button>
          </header>

          <div className="mt-5">
            {data ? (
              <HistoryContent key={`${docId}-${focus?.alertId ?? ''}`} history={data} focus={focus} />
            ) : notFound ? (
              <div className="space-y-4">
                <p className="rounded-xl border border-warn-200 bg-warn-50 px-4 py-3 text-sm text-warn-700">
                  链上不存在文档 <span className="font-mono">{docId}</span>：这条切片从未登记上链，来源无法追溯，这正是未登记注入或定向投毒的典型特征。
                </p>
                {focus && <FocusBanner focus={focus} versions={[]} />}
              </div>
            ) : history.error !== undefined ? (
              <ErrorPanel error={history.error} onRetry={history.reload} title="文档历史读取失败" />
            ) : (
              <LoadingBlock label="正在读取链上版本记录…" />
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
