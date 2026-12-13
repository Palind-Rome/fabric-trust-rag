import { useSearchParams } from 'react-router';
import {
  CircleCheck,
  CircleX,
  Columns3,
  GraduationCap,
  Link2,
  Play,
  Search,
  ShieldCheck,
  Stethoscope,
  type LucideIcon,
} from 'lucide-react';
import { useId, useState } from 'react';
import { BlockedAlertBanner } from '../components/rag/BlockedAlertBanner';
import { TrustProofDrawer } from '../components/rag/TrustProofDrawer';
import { ErrorPanel, LoadingBlock } from '../components/ui/Feedback';
import { TONE_STYLES } from '../components/ui/tone';
import type { Tone } from '../context/connection';
import { useApiQuery } from '../hooks/useApiQuery';
import { shortHash } from '../lib/format';
import { RAG_MODE_META, latencySegments, orderResults, type LatencyStage } from '../lib/ragCompare';
import type { LatencyBreakdown, RagMode, RagQueryResponse, UsedChunk } from '../types/api';

const PILL = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap';

const MODE_ICONS: Record<RagMode, LucideIcon> = {
  traditional: Search,
  basic_blockchain: Link2,
  trusted: ShieldCheck,
};

const MODE_ACCENT: Record<RagMode, { bar: string; tile: string; border: string }> = {
  traditional: { bar: 'bg-night-300', tile: 'bg-night-800 text-white', border: 'border-line' },
  basic_blockchain: { bar: 'bg-info-500', tile: 'bg-info-50 text-info-700', border: 'border-info-200' },
  trusted: { bar: 'bg-brand-500', tile: 'bg-brand-50 text-brand-700', border: 'border-brand-300' },
};

const SEGMENT_COLOR: Record<LatencyStage, string> = {
  retrieval: 'bg-info-500',
  verification: 'bg-brand-500',
  generation: 'bg-warn-500',
};

interface QuickQuestion {
  query: string;
  hint: string;
  tone: Tone;
}

interface QuickGroup {
  id: string;
  title: string;
  icon: LucideIcon;
  questions: readonly QuickQuestion[];
}

/** 内置演示问题取自 QA 评测集，分别覆盖正常可信回答与待审核 / 已吊销文档的拦截。 */
const QUICK_GROUPS: readonly QuickGroup[] = [
  {
    id: 'medical',
    title: '医疗场景',
    icon: Stethoscope,
    questions: [
      { query: 'WHO 五个手卫生时刻中的第一个是什么？', hint: '已审核 · 正常回答', tone: 'ok' },
      { query: '转科交接中，SBAR 的四部分是什么？', hint: '待审核 · 触发拦截', tone: 'warn' },
    ],
  },
  {
    id: 'education',
    title: '教研场景',
    icon: GraduationCap,
    questions: [
      { query: '检索期为什么会取多于目标 Top-K 的候选切片？', hint: '已吊销 · 触发拦截', tone: 'warn' },
      { query: 'Qdrant 中一个点包含哪三类内容？', hint: '待审核 · 触发拦截', tone: 'warn' },
    ],
  },
];

const DEFAULT_QUESTION = QUICK_GROUPS[0].questions[0].query;
const TOP_K_OPTIONS = [3, 5, 10] as const;

/**
 * 三模式 RAG 同屏对比问答（#26）：同一问题并行调用 `/api/v1/rag/compare`，
 * 并排展示传统 / 基础区块链 / 可信防投毒三种模式的回答、引用切片与耗时分解；
 * 可信模式额外提供链上凭证抽屉与红色拦截告警横幅。
 */
export function RagComparePage() {
  const inputId = useId();
  const topKId = useId();
  const [params] = useSearchParams();
  const initial = params.get('trial') === 'qdrant' ? 'Qdrant 中一个点包含哪三类内容？' : DEFAULT_QUESTION;
  const [draft, setDraft] = useState(initial);
  const [topK, setTopK] = useState<number>(5);
  const [submitted, setSubmitted] = useState({ query: initial, topK: 5, run: 0 });
  const [selectedChunk, setSelectedChunk] = useState<UsedChunk | null>(null);

  const compare = useApiQuery(`rag-compare:${submitted.run}:${submitted.topK}:${submitted.query}`, (api) =>
    api.ragCompare({ query: submitted.query, top_k: submitted.topK }),
  );

  const results = compare.data ? orderResults(compare.data.results) : [];
  const trusted = results.find((result) => result.mode === 'trusted');
  const blocked = trusted?.blocked_chunks ?? [];
  const hasData = compare.data !== undefined;
  // `useApiQuery` 在新请求完成前保留上一份 data，结果区必须以 data.query 标注，
  // 否则切换问题后会把旧结果错标成新问题。
  const resultQuery = compare.data?.query ?? submitted.query;
  const resultStale = compare.loading && hasData;
  const pendingNewQuery = resultStale && resultQuery !== submitted.query;

  function runCompare(query: string, nextTopK = topK) {
    const normalized = query.trim();
    if (!normalized) return;
    setDraft(normalized);
    setSelectedChunk(null);
    setSubmitted((previous) => ({ query: normalized, topK: nextTopK, run: previous.run + 1 }));
  }

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-night-800 text-brand-300">
          <Columns3 aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">三模式 RAG 同屏对比问答</h1>
          <p className="mt-1.5 max-w-3xl text-muted">
            同一个问题并行运行三种检索增强生成模式：传统 RAG 直接采信检索结果，基础区块链 RAG 只检查链上登记，
            可信防投毒 RAG 逐切片核验哈希、审核状态与版本，并实时拦截异常切片。
          </p>
        </div>
        {compare.loading && hasData && (
          <span role="status" className={`${PILL} ${TONE_STYLES.info.pill}`}>
            正在更新对比结果…
          </span>
        )}
      </header>

      <section aria-labelledby="compare-form-title" className="mt-6 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-5">
        <h2 id="compare-form-title" className="sr-only">
          提问与快捷问题
        </h2>
        <form
          className="flex flex-col gap-3 lg:flex-row lg:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            runCompare(draft);
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor={inputId} className="text-sm font-semibold">
              向三种 RAG 模式同时提问
            </label>
            <input
              id={inputId}
              type="text"
              value={draft}
              maxLength={200}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="输入一个医疗或教研问题，例如：WHO 五个手卫生时刻中的第一个是什么？"
              className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2.5 text-sm text-ink outline-none placeholder:text-muted focus:border-brand-500"
            />
          </div>
          <div className="flex items-end gap-2">
            <div>
              <label htmlFor={topKId} className="block text-sm font-semibold">
                Top-K
              </label>
              <select
                id={topKId}
                value={topK}
                onChange={(event) => setTopK(Number(event.target.value))}
                className="mt-1 cursor-pointer rounded-xl border border-line bg-canvas px-3 py-2.5 text-sm font-semibold text-ink outline-none focus:border-brand-500"
              >
                {TOP_K_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={!draft.trim()}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-night-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-night-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play aria-hidden="true" className="size-4" />
              运行三模式对比
            </button>
          </div>
        </form>

        <div className="mt-4 border-t border-line-soft pt-3">
          <p className="text-xs font-bold tracking-wide text-muted uppercase">快捷提问</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {QUICK_GROUPS.map((group) => {
              const Icon = group.icon;
              return (
                <div key={group.id} className="rounded-xl border border-line-soft bg-canvas/50 p-2.5">
                  <p className="flex items-center gap-1.5 text-xs font-bold text-muted">
                    <Icon aria-hidden="true" className="size-4" />
                    {group.title}
                  </p>
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    {group.questions.map((question) => (
                      <button
                        key={question.query}
                        type="button"
                        title={question.query}
                        onClick={() => runCompare(question.query)}
                        className="flex cursor-pointer flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-2 text-left text-sm hover:border-brand-300 hover:bg-brand-50/40"
                      >
                        <span className="min-w-0 flex-1">{question.query}</span>
                        <span className={`${PILL} ${TONE_STYLES[question.tone].pill}`}>{question.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <div className="mt-6" aria-busy={compare.loading}>
        {compare.error !== undefined && (
          <ErrorPanel
            error={compare.error}
            onRetry={compare.reload}
            title={hasData ? '刷新失败，当前显示上一次的对比结果' : '三模式对比问答失败'}
          />
        )}

        {!hasData && compare.loading && <LoadingBlock label="正在并行运行传统、基础区块链与可信防投毒三种模式…" />}

        {hasData && (
          <>
            <p className="text-sm text-muted">
              当前结果对应问题：<span className="font-semibold text-ink">{resultQuery}</span>
              <span className="mx-1.5">·</span>Top-K{' '}
              {resultStale ? (
                <span className="font-semibold text-ink">更新中</span>
              ) : (
                <span className="font-mono font-semibold text-ink">{submitted.topK}</span>
              )}
            </p>

            {resultStale && (
              <div role="status" className={`mt-2 rounded-xl border px-3 py-2 text-sm font-semibold ${TONE_STYLES.info.banner}`}>
                {pendingNewQuery ? '正在按新问题重新计算，下方暂为上一次结果。' : '正在重新计算，下方暂为上一次结果。'}
              </div>
            )}

            {blocked.length > 0 && (
              <div className="mt-3">
                <BlockedAlertBanner chunks={blocked} />
              </div>
            )}

            <div className="mt-4 grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
              {results.map((result, index) => (
                <ModeResultCard key={result.mode} result={result} index={index} onOpenProof={setSelectedChunk} />
              ))}
            </div>

            {results.length < 3 && (
              <p className="mt-3 text-sm text-muted">后端本次只返回了 {results.length} 种模式的结果，未返回的模式暂不展示。</p>
            )}
          </>
        )}
      </div>

      <TrustProofDrawer chunk={selectedChunk} onClose={() => setSelectedChunk(null)} />
    </div>
  );
}

function ModeResultCard({
  result,
  index,
  onOpenProof,
}: {
  result: RagQueryResponse;
  index: number;
  onOpenProof: (chunk: UsedChunk) => void;
}) {
  const meta = RAG_MODE_META[result.mode];
  const accent = MODE_ACCENT[result.mode];
  const Icon = MODE_ICONS[result.mode];
  const titleId = `mode-result-${result.mode}`;

  return (
    <article aria-labelledby={titleId} className={`flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-surface shadow-sm ${accent.border}`}>
      <div aria-hidden="true" className={`h-1.5 ${accent.bar}`} />
      <div className="flex flex-1 flex-col p-4">
        <header className="flex flex-wrap items-start gap-3">
          <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${accent.tile}`}>
            <Icon aria-hidden="true" className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[11px] text-muted">模式 {String(index + 1).padStart(2, '0')}</p>
            <h2 id={titleId} className="text-lg font-bold">
              {meta.label}
            </h2>
          </div>
          <div className="text-right">
            <p className="font-mono text-2xl leading-none font-bold">
              {result.latency_ms.total}
              <span className="ml-0.5 text-xs font-semibold text-muted">ms</span>
            </p>
            <p className="mt-1 text-[11px] text-muted">端到端耗时</p>
          </div>
        </header>

        <p className="mt-2 text-xs leading-relaxed text-muted">{meta.description}</p>

        <section aria-label="回答" className="mt-3">
          <h3 className="text-xs font-bold tracking-wide text-muted uppercase">回答</h3>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed break-words">{result.answer}</p>
        </section>

        <LatencyBar latency={result.latency_ms} />

        {result.blocked_chunks.length > 0 && (
          <p className="mt-3 rounded-lg border border-alert-200 bg-alert-50 px-2.5 py-1.5 text-xs font-semibold text-alert-700">
            已拦截 {result.blocked_chunks.length} 条异常切片，未进入生成上下文（详见上方红色告警）。
          </p>
        )}

        <section aria-label="引用切片" className="mt-4 border-t border-line-soft pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-bold tracking-wide text-muted uppercase">引用切片</h3>
            <span className="font-mono text-xs text-muted">{result.used_chunks.length} 条</span>
          </div>

          {result.used_chunks.length === 0 ? (
            <p className="mt-2 text-sm text-muted">没有切片进入回答。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {result.used_chunks.map((chunk) => (
                <li key={chunk.chunk_id} className="rounded-xl border border-line-soft bg-canvas/60 p-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="min-w-0 flex-1 truncate text-sm font-semibold" title={chunk.title}>
                      {chunk.title}
                    </p>
                    <VerificationBadge mode={result.mode} chunk={chunk} />
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] break-all text-muted">
                    {chunk.doc_id} · {chunk.chunk_id} · 相似度 {chunk.score.toFixed(4)}
                  </p>
                  {result.mode === 'trusted' &&
                    (chunk.proof ? (
                      <button
                        type="button"
                        onClick={() => onOpenProof(chunk)}
                        className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-brand-100 bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100"
                      >
                        <ShieldCheck aria-hidden="true" className="size-3.5" />
                        查看链上凭证
                        <span className="font-mono font-normal">{shortHash(chunk.proof.tx_id)}</span>
                      </button>
                    ) : (
                      <p className="mt-1.5 text-xs font-semibold text-alert-700">凭证缺失：可信模式未返回该切片的链上凭证。</p>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </article>
  );
}

function VerificationBadge({ mode, chunk }: { mode: RagMode; chunk: UsedChunk }) {
  if (mode === 'trusted') {
    return chunk.verified ? (
      <span className={`${PILL} ${TONE_STYLES.ok.pill}`}>
        <CircleCheck aria-hidden="true" className="size-3.5" />
        验真通过
      </span>
    ) : (
      <span className={`${PILL} ${TONE_STYLES.alert.pill}`}>
        <CircleX aria-hidden="true" className="size-3.5" />
        验真失败
      </span>
    );
  }
  if (mode === 'basic_blockchain') {
    return chunk.verified ? (
      <span className={`${PILL} ${TONE_STYLES.info.pill}`}>
        <CircleCheck aria-hidden="true" className="size-3.5" />
        已登记上链
      </span>
    ) : (
      <span className={`${PILL} ${TONE_STYLES.alert.pill}`}>
        <CircleX aria-hidden="true" className="size-3.5" />
        未登记
      </span>
    );
  }
  return <span className={`${PILL} ${TONE_STYLES.neutral.pill}`}>未校验</span>;
}

function LatencyBar({ latency }: { latency: LatencyBreakdown }) {
  const segments = latencySegments(latency);
  const summary = segments.map((segment) => `${segment.label} ${segment.value} 毫秒`).join('，');

  return (
    <section aria-label="检索、验真、生成耗时分解" className="mt-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-bold tracking-wide text-muted uppercase">耗时分解</h3>
        <span className="font-mono text-[11px] text-muted">总计 {latency.total} ms</span>
      </div>
      <div role="img" aria-label={summary} className="mt-1.5 flex h-2.5 overflow-hidden rounded-full bg-canvas">
        {segments.map(
          (segment) =>
            segment.percent > 0 && (
              <span
                key={segment.stage}
                className={SEGMENT_COLOR[segment.stage]}
                style={{ width: `${segment.percent}%` }}
                title={`${segment.label} ${segment.value} ms（${segment.percent}%）`}
              />
            ),
        )}
      </div>
      <ul className="mt-2 grid grid-cols-3 gap-1.5 text-[11px]">
        {segments.map((segment) => (
          <li key={segment.stage} className="flex items-center gap-1">
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${SEGMENT_COLOR[segment.stage]}`} />
            <span className="text-muted">{segment.label}</span>
            <span className="ml-auto font-mono font-semibold">{segment.value}ms</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
