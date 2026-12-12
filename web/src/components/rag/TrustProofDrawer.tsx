import { CircleCheck, CircleX, ShieldCheck, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { hashText } from '../../lib/crypto';
import type { UsedChunk } from '../../types/api';
import { OrgChip } from '../ui/Badges';

/**
 * 链上可信凭证抽屉：展示单条引用切片的 TxID、区块高度、贡献 / 背书机构、
 * 版本、切片 SHA-256 与 Merkle 根，并在浏览器内复算切片哈希。
 */
export function TrustProofDrawer({ chunk, onClose }: { chunk: UsedChunk | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const proof = chunk?.proof ?? null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (chunk && proof && !dialog.open) dialog.showModal();
    if ((!chunk || !proof) && dialog.open) dialog.close();
  }, [chunk, proof]);

  const computedHash = chunk ? hashText(chunk.text) : '';
  const hashMatches = proof !== null && computedHash === proof.chunk_hash;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-0 ml-auto h-dvh max-h-dvh w-[min(31rem,100vw)] rounded-none border-0 border-l border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-night-950/60"
    >
      {chunk && proof && (
        <div className="flex h-full flex-col">
          <header className="flex items-start justify-between gap-4 border-b border-line bg-night-800 px-5 py-4 text-white">
            <div className="flex min-w-0 items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/10 text-brand-300">
                <ShieldCheck aria-hidden="true" className="size-5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs text-night-200">引用切片 · 链上可信凭证</p>
                <h2 id={titleId} className="text-lg font-bold">
                  {chunk.title}
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭凭证"
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-night-200 hover:bg-white/10"
            >
              <X aria-hidden="true" className="size-5" />
            </button>
          </header>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
            <section aria-label="切片来源">
              <h3 className="text-sm font-bold">切片来源</h3>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
                <dt className="text-muted">文档 ID</dt>
                <dd className="font-mono text-xs break-all">{chunk.doc_id}</dd>
                <dt className="text-muted">切片 ID</dt>
                <dd className="font-mono text-xs break-all">{chunk.chunk_id}</dd>
                <dt className="text-muted">相似度</dt>
                <dd className="font-mono text-xs">{chunk.score.toFixed(4)}</dd>
              </dl>
            </section>

            <section aria-label="链上存证">
              <h3 className="text-sm font-bold">链上存证</h3>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted">交易 ID</dt>
                <dd className="font-mono text-xs break-all">{proof.tx_id}</dd>
                <dt className="text-muted">区块高度</dt>
                <dd className="font-mono font-semibold">#{proof.block_number}</dd>
                <dt className="text-muted">贡献机构</dt>
                <dd>
                  <OrgChip orgId={proof.author_org} detail />
                </dd>
                <dt className="text-muted">背书机构</dt>
                <dd className="flex flex-wrap gap-x-3 gap-y-1">
                  {proof.approvers.length ? (
                    proof.approvers.map((orgId) => <OrgChip key={orgId} orgId={orgId} />)
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </dd>
                <dt className="text-muted">文档版本</dt>
                <dd className="font-mono font-semibold">v{proof.version}</dd>
                <dt className="text-muted">Merkle 根</dt>
                <dd className="font-mono text-xs break-all">{proof.merkle_root}</dd>
              </dl>
            </section>

            <section aria-label="切片哈希核验">
              <h3 className="text-sm font-bold">切片 SHA-256</h3>
              <p className="mt-2 rounded-xl bg-canvas px-3 py-2 font-mono text-xs break-all">{proof.chunk_hash}</p>
              <p
                className={`mt-2 flex items-start gap-1.5 text-xs font-semibold ${
                  hashMatches ? 'text-brand-700' : 'text-alert-700'
                }`}
              >
                {hashMatches ? (
                  <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                ) : (
                  <CircleX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                )}
                {hashMatches
                  ? '浏览器按同一规范化规则复算的切片哈希与链上凭证一致'
                  : '复算的切片哈希与链上凭证不一致：当前引用文本可能已被替换'}
              </p>
            </section>

            <section aria-label="引用切片原文">
              <h3 className="text-sm font-bold">引用切片原文</h3>
              <blockquote className="mt-2 rounded-xl border border-line-soft bg-canvas px-3 py-2 text-sm leading-relaxed break-words">
                {chunk.text}
              </blockquote>
            </section>
          </div>
        </div>
      )}
    </dialog>
  );
}
