import { ClipboardCheck, Columns3, LayoutDashboard, ScrollText } from 'lucide-react';
import { PagePlaceholder } from '../components/PagePlaceholder';

export function OverviewPage() {
  return (
    <PagePlaceholder
      title="联盟总览"
      description="三机构联盟网络、区块高度与知识库整体状态一屏掌握，作为答辩演示的开场页。"
      icon={LayoutDashboard}
      issues={[{ number: 23, owner: '@FEnjoyit', title: '联盟区块链总览与多机构审核工作台' }]}
      wireframe={[
        { label: '区块高度', span: 2 },
        { label: '活跃机构', span: 2 },
        { label: '知识文档（已审 / 待审）', span: 2 },
        { label: '联盟拓扑：Org1 · Org2 · Org3 · Raft Orderer', span: 4, tall: true },
        { label: '拦截告警与被篡改切片', span: 2, tall: true },
        { label: '最新上链交易', span: 6 },
      ]}
      endpoints={['GET /api/v1/overview', 'GET /api/v1/health']}
    />
  );
}

export function GovernancePage() {
  return (
    <PagePlaceholder
      title="知识治理"
      description="多机构知识贡献入库、k-of-n 跨机构背书审核、驳回与吊销，全过程上链留痕。"
      icon={ClipboardCheck}
      issues={[{ number: 23, owner: '@FEnjoyit', title: '联盟区块链总览与多机构审核工作台' }]}
      wireframe={[
        { label: '知识贡献入库表单', span: 2, tall: true },
        { label: '待审核队列（按当前机构角色过滤）', span: 4, tall: true },
        { label: '背书进度与投票记录', span: 3 },
        { label: '切片哈希与 Merkle 根', span: 3 },
      ]}
      endpoints={[
        'POST /api/v1/documents',
        'GET /api/v1/documents',
        'POST /api/v1/documents/{doc_id}/approve',
        'POST /api/v1/documents/{doc_id}/reject',
        'POST /api/v1/documents/{doc_id}/revoke',
      ]}
    />
  );
}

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
