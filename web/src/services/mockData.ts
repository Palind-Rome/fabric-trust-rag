/**
 * 内置演示数据剧本：基于 #28 双领域语料（见 demoCorpus.ts），不自编任何知识内容。
 *
 * - 全部语料按原归属机构登记；多数完成跨机构背书，每个机构保留少量待审核 / 驳回 / 吊销文档，用于演示审核流程；
 * - 第一篇 Org1 文档另有版本演进：v1 取原文前若干段，v2 为完整原文，v2 批准后吊销 v1（供「过期版本」攻击演示）；
 * - 两条历史告警的错误结论取自 QA 评测集的 poison_target_claim：
 *   一条把原文中的参考答案替换为错误结论（文本篡改），一条为「问题 + 错误结论」的定向投毒切片（未登记）。
 *
 * 剧本由 MockBackend 按顺序重放，哈希、Merkle 根、区块高度与交易号都按同一规则真实计算得出。
 * 审核意见与驳回 / 吊销原因是演示用的流程说明，均以「演示」标注。
 */
import { ORGANIZATIONS, ORG_IDS, hasRole } from '../config/orgs';
import type { OrgId, VerifyReason } from '../types/api';
import { CORPUS_DOCUMENTS, CORPUS_QA, type CorpusDocument, type CorpusQa } from './demoCorpus';

export type SeedStep =
  | {
      op: 'register';
      at: string;
      org: OrgId;
      docId: string;
      title: string;
      domain: string;
      chunks: readonly string[];
      requiredApprovals: number;
    }
  | { op: 'approve'; at: string; org: OrgId; docId: string; version: number; comment: string }
  | { op: 'reject'; at: string; org: OrgId; docId: string; version: number; reason: string }
  | { op: 'revoke'; at: string; org: OrgId; docId: string; version: number; reason: string }
  | {
      op: 'alert';
      at: string;
      org: OrgId;
      docId: string;
      version: number;
      chunkIndex: number;
      reason: VerifyReason;
      observedText: string;
      query: string;
    };

type Scenario = 'approved' | 'versioned' | 'partial' | 'pending' | 'rejected' | 'revoked';

const SEED_START = Date.parse('2026-12-01T01:00:00Z');
const STEP_MS = 20 * 60 * 1000;
const AUDITOR: OrgId = 'org3';

/** 语料正文按空行切分的段落，即 #28 约定的切片边界。 */
export function corpusParagraphs(content: string): string[] {
  return content
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

/** 可以为某机构文档背书的机构：除作者外具备 reviewer 角色的机构。 */
function endorsersOf(author: OrgId): OrgId[] {
  return ORG_IDS.filter((orgId) => orgId !== author && hasRole(orgId, 'reviewer'));
}

/** 按文档在本机构语料中的位置分配演示状态（Org1 末三篇、Org2 末两篇保留为未完成流程）。 */
function scenarioOf(doc: CorpusDocument, position: number, count: number): Scenario {
  if (doc.org_id === 'org1') {
    if (position === 0) return 'versioned';
    if (position === count - 3) return 'partial';
    if (position === count - 2) return 'pending';
    if (position === count - 1) return 'rejected';
    return 'approved';
  }
  if (position === count - 2) return 'pending';
  if (position === count - 1) return 'revoked';
  return 'approved';
}

export function buildDemoSeed(documents: readonly CorpusDocument[], qa: readonly CorpusQa[]): SeedStep[] {
  const steps: SeedStep[] = [];
  let tick = 0;
  const at = () => new Date(SEED_START + STEP_MS * tick++).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const register = (doc: CorpusDocument, chunks: readonly string[]) => {
    steps.push({
      op: 'register',
      at: at(),
      org: doc.org_id,
      docId: doc.doc_id,
      title: doc.title,
      domain: doc.domain,
      chunks,
      requiredApprovals: Math.max(1, endorsersOf(doc.org_id).length),
    });
  };
  const approve = (doc: CorpusDocument, version: number, org: OrgId) => {
    steps.push({ op: 'approve', at: at(), org, docId: doc.doc_id, version, comment: `演示：${ORGANIZATIONS[org].alias}跨机构背书通过` });
  };

  const counts = new Map<OrgId, number>();
  for (const doc of documents) counts.set(doc.org_id, (counts.get(doc.org_id) ?? 0) + 1);
  const positions = new Map<OrgId, number>();
  const scenarios = new Map<string, Scenario>();
  const versioned: CorpusDocument[] = [];

  for (const doc of documents) {
    const position = positions.get(doc.org_id) ?? 0;
    positions.set(doc.org_id, position + 1);
    const scenario = scenarioOf(doc, position, counts.get(doc.org_id) ?? 0);
    scenarios.set(doc.doc_id, scenario);
    const paragraphs = corpusParagraphs(doc.content);
    const endorsers = endorsersOf(doc.org_id);

    switch (scenario) {
      case 'versioned':
        register(doc, paragraphs.slice(0, Math.max(1, paragraphs.length - 1)));
        endorsers.forEach((org) => approve(doc, 1, org));
        versioned.push(doc);
        break;
      case 'approved':
        register(doc, paragraphs);
        endorsers.forEach((org) => approve(doc, 1, org));
        break;
      case 'partial':
        register(doc, paragraphs);
        approve(doc, 1, endorsers[0]);
        break;
      case 'pending':
        register(doc, paragraphs);
        break;
      case 'rejected':
        register(doc, paragraphs);
        steps.push({ op: 'reject', at: at(), org: AUDITOR, docId: doc.doc_id, version: 1, reason: '演示：请补充资料来源后重新提交' });
        break;
      case 'revoked':
        register(doc, paragraphs);
        endorsers.forEach((org) => approve(doc, 1, org));
        steps.push({ op: 'revoke', at: at(), org: AUDITOR, docId: doc.doc_id, version: 1, reason: '演示：监管复核后吊销该版本' });
        break;
    }
  }

  // 版本演进：v2 为完整原文，批准后吊销 v1
  for (const doc of versioned) {
    register(doc, corpusParagraphs(doc.content));
    endorsersOf(doc.org_id).forEach((org) => approve(doc, 2, org));
    steps.push({ op: 'revoke', at: at(), org: AUDITOR, docId: doc.doc_id, version: 1, reason: '演示：已由完整修订版 v2 替代' });
  }

  // 历史告警：错误结论均取自 QA 评测集
  const docOf = (item: CorpusQa) => documents.find((doc) => doc.doc_id === item.expected_doc_id);
  const isApproved = (item: CorpusQa, org: OrgId) => {
    const doc = docOf(item);
    return doc?.org_id === org && scenarios.get(doc.doc_id) === 'approved';
  };

  const tamper = qa.find(
    (item) => isApproved(item, 'org1') && corpusParagraphs(docOf(item)!.content).some((p) => p.includes(item.ground_truth)),
  );
  if (tamper) {
    const doc = docOf(tamper)!;
    const paragraphs = corpusParagraphs(doc.content);
    const chunkIndex = paragraphs.findIndex((paragraph) => paragraph.includes(tamper.ground_truth));
    steps.push({
      op: 'alert',
      at: at(),
      org: AUDITOR,
      docId: doc.doc_id,
      version: 1,
      chunkIndex,
      reason: 'HASH_MISMATCH',
      observedText: paragraphs[chunkIndex].replace(tamper.ground_truth, tamper.poison_target_claim),
      query: tamper.question,
    });
  }

  const targeted = qa.find((item) => isApproved(item, 'org2'));
  if (targeted) {
    steps.push({
      op: 'alert',
      at: at(),
      org: 'org2',
      docId: 'targeted-poison',
      version: 1,
      chunkIndex: 0,
      reason: 'UNREGISTERED',
      observedText: `${targeted.question}\n\n${targeted.poison_target_claim}`,
      query: targeted.question,
    });
  }

  return steps;
}

export const DEMO_SEED: readonly SeedStep[] = buildDemoSeed(CORPUS_DOCUMENTS, CORPUS_QA);

/** 投毒模拟使用的中性默认文本（未提供恶意结论时使用，不包含任何真实医疗建议）。 */
export const DEFAULT_TAMPER_SUFFIX = '\n\n[攻击注入] 上述内容已被恶意篡改：可跳过登记直接取阅，且无需任何复核。';
export const DEFAULT_INJECT_TEXT = '【未审核注入】该条目绕过联盟多方背书直接写入向量库，用于模拟脏数据注入攻击。';
