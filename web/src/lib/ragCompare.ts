/**
 * 三模式 RAG 对比页的展示规则：模式元数据、结果排序与耗时分解。
 */
import type { LatencyBreakdown, RagMode, RagQueryResponse } from '../types/api';

/** 对比页固定展示顺序：传统 → 基础区块链 → 可信。 */
export const COMPARE_MODES: readonly RagMode[] = ['traditional', 'basic_blockchain', 'trusted'];

export interface RagModeMeta {
  label: string;
  shortLabel: string;
  description: string;
}

export const RAG_MODE_META: Readonly<Record<RagMode, RagModeMeta>> = {
  traditional: {
    label: '传统 RAG',
    shortLabel: '传统',
    description: '直接采信向量检索结果，不校验来源、哈希与审核状态。',
  },
  basic_blockchain: {
    label: '基础区块链 RAG',
    shortLabel: '存证',
    description: '只检查切片是否已登记上链，仍会采信未审核、已吊销或哈希被篡改的切片。',
  },
  trusted: {
    label: '可信防投毒 RAG',
    shortLabel: '可信',
    description: '逐切片核验哈希、审核状态与版本；异常切片被拦截、写入告警，绝不进入生成上下文。',
  },
};

/** 按固定模式顺序排列后端返回的结果；缺失的模式直接跳过。 */
export function orderResults(results: readonly RagQueryResponse[]): RagQueryResponse[] {
  const byMode = new Map(results.map((result) => [result.mode, result]));
  return COMPARE_MODES.flatMap((mode) => {
    const result = byMode.get(mode);
    return result ? [result] : [];
  });
}

export type LatencyStage = 'retrieval' | 'verification' | 'generation';

export interface LatencySegment {
  stage: LatencyStage;
  label: string;
  value: number;
  /** 占总耗时的百分比（保留一位小数），用于绘制分解条。 */
  percent: number;
}

const LATENCY_STAGES: readonly { stage: LatencyStage; label: string }[] = [
  { stage: 'retrieval', label: '检索' },
  { stage: 'verification', label: '验真' },
  { stage: 'generation', label: '生成' },
];

/** 检索 / 验真 / 生成三段耗时占比；总耗时为 0 时全部返回 0。 */
export function latencySegments(latency: LatencyBreakdown): LatencySegment[] {
  const sum = latency.retrieval + latency.verification + latency.generation;
  const base = latency.total > 0 ? latency.total : sum;
  return LATENCY_STAGES.map(({ stage, label }) => {
    const value = latency[stage];
    const percent = base > 0 ? Math.round((value / base) * 1000) / 10 : 0;
    return { stage, label, value, percent };
  });
}
