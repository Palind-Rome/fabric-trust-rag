import { Columns3, ScrollText } from 'lucide-react';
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

export function AuditPage() {
  return (
    <PagePlaceholder
      title="审计与实验大屏"
      description="链上投毒告警时间线、文档版本演进与切片哈希核验，以及 5%–30% 投毒实验评估指标。"
      icon={ScrollText}
      issues={[
        { number: 24, owner: '@FEnjoyit', title: '链上审计告警时间线与切片哈希核验' },
        { number: 27, owner: '@Aphrody-Dy', title: '实验评估指标可视化大屏' },
      ]}
      wireframe={[
        { label: '链上审计告警时间线', span: 3, tall: true },
        { label: '文档版本演进 / 切片哈希核验', span: 3, tall: true },
        { label: '投毒拦截率 · 攻击成功率 · 误报率', span: 3 },
        { label: 'RAGAs 质量与延迟指标', span: 3 },
      ]}
      endpoints={['GET /api/v1/alerts', 'GET /api/v1/documents/{doc_id}/history', 'GET /api/v1/metrics/experiments']}
    />
  );
}
