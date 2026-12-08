/**
 * #28 双领域语料（togetstar 维护，源文件位于 experiments/datasets）。
 * 前端镜像构建只包含 web/ 目录，因此使用 src/data/corpus 下的同步副本（npm run sync-corpus）。
 */
import { isOrgId } from '../config/orgs';
import documentsJson from '../data/corpus/documents.json';
import qaJson from '../data/corpus/qa_benchmark.json';
import type { OrgId } from '../types/api';

/** 语料文档：可直接作为 `POST /api/v1/documents` 请求体。 */
export interface CorpusDocument {
  doc_id: string;
  title: string;
  domain: string;
  org_id: OrgId;
  content: string;
}

/** 标准问答：`poison_target_claim` 是隔离评测中预设的错误结论。 */
export interface CorpusQa {
  qa_id: string;
  question: string;
  ground_truth: string;
  expected_doc_id: string;
  poison_target_claim: string;
}

function requireText(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} 缺少字段 ${key}`);
  return value;
}

function asRecords(raw: unknown, file: string): Record<string, unknown>[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(`演示语料 ${file} 为空或格式错误`);
  return raw as Record<string, unknown>[];
}

/** 校验并读取语料文档；字段缺失或机构非法时立即报错（Fail Fast）。 */
export function parseCorpusDocuments(raw: unknown): CorpusDocument[] {
  return asRecords(raw, 'documents.json').map((record, index) => {
    const label = `documents.json 第 ${index + 1} 篇`;
    const orgId = record.org_id;
    if (!isOrgId(orgId)) throw new Error(`${label} 的 org_id 非法：${String(orgId)}`);
    return {
      doc_id: requireText(record, 'doc_id', label),
      title: requireText(record, 'title', label),
      domain: requireText(record, 'domain', label),
      org_id: orgId,
      content: requireText(record, 'content', label),
    };
  });
}

export function parseCorpusQa(raw: unknown): CorpusQa[] {
  return asRecords(raw, 'qa_benchmark.json').map((record, index) => {
    const label = `qa_benchmark.json 第 ${index + 1} 条`;
    return {
      qa_id: requireText(record, 'qa_id', label),
      question: requireText(record, 'question', label),
      ground_truth: requireText(record, 'ground_truth', label),
      expected_doc_id: requireText(record, 'expected_doc_id', label),
      poison_target_claim: requireText(record, 'poison_target_claim', label),
    };
  });
}

export const CORPUS_DOCUMENTS: readonly CorpusDocument[] = parseCorpusDocuments(documentsJson);
export const CORPUS_QA: readonly CorpusQa[] = parseCorpusQa(qaJson);
