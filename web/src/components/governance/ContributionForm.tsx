import { CircleCheck, CircleX, FilePlus2, Upload } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { ORGANIZATIONS, hasRole } from '../../config/orgs';
import { useSession } from '../../context/session';
import { formatChunkId, merkleRoot } from '../../lib/crypto';
import { shortHash } from '../../lib/format';
import { DOMAIN_OPTIONS, eligibleEndorsers, maxRequiredApprovals } from '../../lib/governance';
import { ApiError, describeError } from '../../services/errors';
import type { DocumentCreateResponse, DocumentFormat, OrgId } from '../../types/api';
import { StatusBadge } from '../ui/Badges';
import { Notice } from '../ui/Feedback';

const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const FORMAT_OPTIONS: readonly { value: DocumentFormat; label: string }[] = [
  { value: 'text', label: '纯文本' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'json', label: 'JSON' },
];

function safeMerkleRoot(hashes: readonly string[]): string | null {
  try {
    return merkleRoot(hashes);
  } catch {
    return null;
  }
}

function UploadResult({ result, author }: { result: DocumentCreateResponse; author: OrgId }) {
  const recomputed = safeMerkleRoot(result.chunk_hashes);
  const consistent = recomputed === result.merkle_root;
  const endorsers = eligibleEndorsers(author).map((orgId) => ORGANIZATIONS[orgId].label);

  return (
    <section aria-label="上链登记结果" className="mt-4 rounded-2xl border border-brand-100 bg-brand-50/60 p-4">
      <p className="flex items-center gap-2 font-semibold text-brand-700">
        <CircleCheck aria-hidden="true" className="size-5" />
        已登记上链，等待跨机构背书
      </p>
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted">文档</dt>
        <dd className="font-mono break-all">
          {result.doc_id} · v{result.version}
        </dd>
        <dt className="text-muted">状态</dt>
        <dd>
          <StatusBadge status={result.status} />
        </dd>
        <dt className="text-muted">交易 / 区块</dt>
        <dd className="font-mono" title={result.tx_id}>
          {shortHash(result.tx_id)} · #{result.block_number}
        </dd>
      </dl>

      <div className="mt-3">
        <p className="text-xs font-semibold text-muted">Merkle 根</p>
        <p className="mt-1 rounded-lg bg-surface px-2.5 py-1.5 font-mono text-xs break-all">{result.merkle_root}</p>
        <p className={`mt-1.5 flex items-center gap-1.5 text-xs font-semibold ${consistent ? 'text-brand-700' : 'text-alert-700'}`}>
          {consistent ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
          {consistent ? '浏览器本地按切片哈希复算 Merkle 根：一致' : '浏览器本地复算的 Merkle 根与后端返回不一致'}
        </p>
      </div>

      <div className="mt-3">
        <p className="text-xs font-semibold text-muted">切片 SHA-256（{result.chunk_count}）</p>
        <ol className="mt-1 max-h-56 space-y-1 overflow-y-auto pr-1">
          {result.chunk_hashes.map((hash, index) => (
            <li key={`${index}-${hash}`} className="rounded-lg bg-surface px-2.5 py-1.5">
              <p className="font-mono text-xs text-muted">{formatChunkId(result.doc_id, result.version, index)}</p>
              <p className="font-mono text-xs break-all">{hash}</p>
            </li>
          ))}
        </ol>
      </div>

      {endorsers.length > 0 && (
        <p className="mt-3 text-sm text-brand-700">
          下一步：在顶部切换到 {endorsers.join(' / ')}，在右侧列表中完成跨机构背书。
        </p>
      )}
    </section>
  );
}

/** 知识贡献入库表单：提交后由后端切片、计算 SHA-256 / Merkle 根、机构签名并登记上链。 */
export function ContributionForm({ onSubmitted }: { onSubmitted: (result: DocumentCreateResponse) => void }) {
  const { api, orgId, org } = useSession();
  const id = useId();
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState<string>('medical');
  const [docId, setDocId] = useState('');
  const [format, setFormat] = useState<DocumentFormat>('text');
  const [required, setRequired] = useState(2);
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{ response: DocumentCreateResponse; author: OrgId } | null>(null);

  const canContribute = hasRole(orgId, 'contributor');
  const maxRequired = Math.max(1, maxRequiredApprovals(orgId));
  const effectiveRequired = Math.min(required, maxRequired);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedId = docId.trim();
    if (trimmedId && !DOC_ID_PATTERN.test(trimmedId)) {
      setError(new Error('文档 ID 只能包含字母、数字、点、下划线和连字符，且以字母或数字开头'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await api.createDocument({
        title: title.trim(),
        domain,
        content,
        org_id: orgId,
        doc_id: trimmedId || undefined,
        format,
        required_approvals: effectiveRequired,
      });
      setResult({ response, author: orgId });
      setTitle('');
      setDocId('');
      setContent('');
      onSubmitted(response);
    } catch (caught) {
      setError(caught);
    } finally {
      setSubmitting(false);
    }
  }

  const fieldErrors = error instanceof ApiError ? error.fields : [];
  const inputClass =
    'mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 disabled:bg-canvas';

  return (
    <section aria-labelledby={`${id}-title`} className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <h2 id={`${id}-title`} className="flex items-center gap-2 text-lg font-bold">
        <FilePlus2 aria-hidden="true" className="size-5 text-brand-600" />
        知识贡献入库
      </h2>
      <p className="mt-0.5 text-sm text-muted">以 {org.display_name} 身份提交</p>

      {!canContribute && (
        <div className="mt-3">
          <Notice tone="alert">{org.label} 不具备知识贡献角色，请切换到 Org1 或 Org2 提交文档。</Notice>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <fieldset disabled={!canContribute || submitting} className="space-y-3">
          <div>
            <label htmlFor={`${id}-doc-title`} className="text-sm font-medium">
              标题
            </label>
            <input
              id={`${id}-doc-title`}
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="知识文档标题"
              className={inputClass}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-domain`} className="text-sm font-medium">
                领域
              </label>
              <select id={`${id}-domain`} value={domain} onChange={(event) => setDomain(event.target.value)} className={inputClass}>
                {DOMAIN_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${id}-format`} className="text-sm font-medium">
                格式
              </label>
              <select
                id={`${id}-format`}
                value={format}
                onChange={(event) => setFormat(event.target.value as DocumentFormat)}
                className={inputClass}
              >
                {FORMAT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`${id}-doc-id`} className="text-sm font-medium">
                文档 ID <span className="font-normal text-muted">（可选）</span>
              </label>
              <input
                id={`${id}-doc-id`}
                value={docId}
                maxLength={128}
                onChange={(event) => setDocId(event.target.value)}
                placeholder="留空则自动生成"
                title="使用已存在的文档 ID 再次提交，会登记为该文档的新版本"
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label htmlFor={`${id}-required`} className="text-sm font-medium">
                背书门槛（k-of-n）
              </label>
              <select
                id={`${id}-required`}
                value={effectiveRequired}
                onChange={(event) => setRequired(Number(event.target.value))}
                className={inputClass}
                aria-describedby={`${id}-required-hint`}
              >
                {Array.from({ length: maxRequired }, (_, index) => index + 1).map((value) => (
                  <option key={value} value={value}>
                    需 {value} 家机构背书
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p id={`${id}-required-hint`} className="-mt-1 text-xs text-muted">
            可为 {org.label} 背书的机构：
            {eligibleEndorsers(orgId)
              .map((endorser) => ORGANIZATIONS[endorser].label)
              .join('、') || '无'}
            ，门槛不能超过该数量。
          </p>

          <div>
            <label htmlFor={`${id}-content`} className="text-sm font-medium">
              文档内容
            </label>
            <textarea
              id={`${id}-content`}
              required
              rows={7}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="段落之间空一行；后端会切片并逐片计算 SHA-256"
              className={`${inputClass} resize-y leading-relaxed`}
            />
          </div>
        </fieldset>

        {error !== null && (
          <Notice tone="alert">
            <p>提交失败：{describeError(error)}</p>
            {fieldErrors.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {fieldErrors.map((field) => (
                  <li key={field.field}>
                    <code className="font-mono">{field.field}</code>：{field.message}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        )}

        <button
          type="submit"
          disabled={!canContribute || submitting}
          className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Upload aria-hidden="true" className="size-4" />
          {submitting ? '正在切片并登记上链…' : '提交并登记上链'}
        </button>
      </form>

      {result && <UploadResult result={result.response} author={result.author} />}
    </section>
  );
}
