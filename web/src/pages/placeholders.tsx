import { ArrowUpRight, ChartColumn, Columns3 } from 'lucide-react';
import { PagePlaceholder } from '../components/PagePlaceholder';

export function RagComparePage() {
  return (
    <PagePlaceholder
      title="三模式对比问答"
      description="同一问题同屏对比传统 RAG、基础区块链 RAG 与可信防投毒 RAG 的回答、凭证与拦截告警。"
      icon={Columns3}
      issues={[{ number: 26, owner: '@Aphrody-Dy', title: '三模式 RAG 同屏对比问答' }]}
      wireframe={[
        { label: '提问输入与 Top-K 设置', span: 6 },
        { label: '传统 RAG', span: 2, tall: true },
        { label: '基础区块链 RAG', span: 2, tall: true },
        { label: '可信 RAG（链上凭证 / 拦截告警）', span: 2, tall: true },
        { label: '检索 · 验真 · 生成耗时拆分', span: 6 },
      ]}
      endpoints={['POST /api/v1/rag/compare', 'POST /api/v1/rag/query']}
    />
  );
}

/** 审计与实验大屏中的实验指标区域，占位待 #27 实现。 */
export function ExperimentMetricsSection() {
  return (
    <section aria-labelledby="metrics-title" className="rounded-2xl border-2 border-dashed border-line bg-surface/60 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <ChartColumn aria-hidden="true" className="size-5 text-muted" />
        <h2 id="metrics-title" className="text-lg font-bold">
          实验评估指标
        </h2>
        <span className="rounded-full border border-warn-200 bg-warn-50 px-2.5 py-0.5 text-xs font-semibold text-warn-700">
          开发中
        </span>
      </div>
      <p className="mt-1.5 text-sm text-muted">
        5%–30% 投毒比例下的投毒拦截率、攻击成功率、误报率，以及 RAGAs 问答质量与验真延迟，数据来自{' '}
        <code className="font-mono text-xs">GET /api/v1/metrics/experiments</code>。由{' '}
        <a
          href="https://github.com/Palind-Rome/fabric-trust-rag/issues/27"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 font-semibold text-ink underline underline-offset-2"
        >
          #27
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </a>
        （@Aphrody-Dy）实现。
      </p>
    </section>
  );
}
