import { describe, expect, it } from 'vitest';
import { hashText, merkleRoot } from '../lib/crypto';
import type { DocumentSummary } from '../types/api';
import { CORPUS_DOCUMENTS } from './demoCorpus';
import { ApiError } from './errors';
import { MockBackend } from './mockBackend';
import { DEMO_SEED, corpusParagraphs } from './mockData';

const fresh = () => new MockBackend({ now: () => new Date('2026-12-08T00:00:00Z') });

/** 按状态挑选演示文档，避免测试依赖具体语料条目。 */
function pick(backend: MockBackend, predicate: (doc: DocumentSummary) => boolean): DocumentSummary {
  const doc = backend.listDocuments({ limit: 100 }).items.find(predicate);
  if (!doc) throw new Error('演示剧本中缺少满足条件的文档');
  return doc;
}

/** 有版本演进的演示文档（第一篇 Org1 语料）。 */
const VERSIONED_DOC = CORPUS_DOCUMENTS.find((doc) => doc.org_id === 'org1')!;

function expectApiError(action: () => unknown, status: number, code: string) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code });
    return;
  }
  throw new Error(`预期抛出 ${status} ${code}`);
}

describe('内置演示账本', () => {
  it('初始剧本生成与契约一致的总览数据，并标注为 mock', () => {
    const overview = fresh().overview();
    expect(overview).toMatchObject({
      block_height: DEMO_SEED.length,
      active_orgs: 3,
      documents: { total: CORPUS_DOCUMENTS.length, approved: CORPUS_DOCUMENTS.length - 5, pending: 3, rejected: 1, revoked: 1 },
      tampered_chunks: 0,
      alerts_total: 2,
      data_source: 'mock',
    });
    expect(overview.organizations.map((org) => org.msp_id)).toEqual(['Org1MSP', 'Org2MSP', 'Org3MSP']);
  });

  it('每个版本的切片哈希与 Merkle 根真实可复算', () => {
    const backend = fresh();
    for (const summary of backend.listDocuments().items) {
      for (const record of backend.documentHistory(summary.doc_id).versions) {
        expect(record.chunk_hashes).toHaveLength(record.chunk_count);
        expect(record.merkle_root).toBe(merkleRoot(record.chunk_hashes));
      }
    }
  });

  it('保留版本演进：v1 取原文前若干段并被吊销，v2 为完整原文并已批准', () => {
    const versions = fresh().documentHistory(VERSIONED_DOC.doc_id).versions;
    const paragraphs = corpusParagraphs(VERSIONED_DOC.content);
    expect(versions.map((record) => [record.version, record.status, record.chunk_count])).toEqual([
      [1, 'REVOKED', paragraphs.length - 1],
      [2, 'APPROVED', paragraphs.length],
    ]);
    expect(versions[1].chunk_hashes).toEqual(paragraphs.map(hashText));
  });
});

describe('多机构背书规则', () => {
  const partial = (doc: DocumentSummary) => doc.status === 'PENDING' && doc.author_org === 'org1' && doc.approval_count === 1;

  it('达到 k-of-n 门槛后自动批准', () => {
    const backend = fresh();
    const doc = pick(backend, partial);
    const result = backend.approveDocument(doc.doc_id, { version: 1, comment: '复核通过' }, 'org3');
    expect(result.document.status).toBe('APPROVED');
    expect(result.document.approvals.map((vote) => vote.org_id)).toEqual(['org2', 'org3']);
    expect(result.block_number).toBe(DEMO_SEED.length + 1);
  });

  it('拒绝无审核角色、自我背书、重复投票与身份不一致', () => {
    const backend = fresh();
    const doc = pick(backend, partial).doc_id;
    const ownByOrg2 = pick(backend, (summary) => summary.status === 'PENDING' && summary.author_org === 'org2').doc_id;
    expectApiError(() => backend.approveDocument(doc, { version: 1 }, 'org1'), 403, 'FORBIDDEN');
    expectApiError(() => backend.approveDocument(ownByOrg2, { version: 1 }, 'org2'), 403, 'FORBIDDEN');
    expectApiError(() => backend.approveDocument(doc, { version: 1 }, 'org2'), 409, 'CONFLICT');
    expectApiError(() => backend.approveDocument(doc, { version: 1, org_id: 'org3' }, 'org2'), 400, 'INVALID_REQUEST');
    expectApiError(() => backend.approveDocument('missing-doc', { version: 1 }, 'org3'), 404, 'NOT_FOUND');
  });

  it('仅审计机构可吊销已批准版本', () => {
    const backend = fresh();
    const doc = pick(backend, (summary) => summary.status === 'APPROVED' && summary.author_org === 'org2').doc_id;
    expectApiError(() => backend.revokeDocument(doc, { version: 1 }, 'org2'), 403, 'FORBIDDEN');
    expect(backend.revokeDocument(doc, { version: 1, reason: '演示吊销' }, 'org3').document.status).toBe('REVOKED');
  });

  it('同一文档再次登记会生成新版本', () => {
    const backend = fresh();
    const created = backend.createDocument(
      { title: VERSIONED_DOC.title, domain: 'medical', content: '第一段。\n\n第二段。', org_id: 'org1', doc_id: VERSIONED_DOC.doc_id },
      'org1',
    );
    expect(created).toMatchObject({ version: 3, status: 'PENDING', chunk_count: 2 });
    expect(created.chunk_hashes).toEqual([hashText('第一段。'), hashText('第二段。')]);
  });
});

describe('投毒攻防与检索期验真', () => {
  it('文本篡改：传统 RAG 被误导，可信 RAG 拦截并告警上链', () => {
    const backend = fresh();
    const attack = backend.simulateAttack({ attack_type: 'tamper_text', poison_ratio: 0.01 });
    expect(attack.diffs).toHaveLength(1);
    const [diff] = attack.diffs;
    const source = CORPUS_DOCUMENTS.find((doc) => doc.doc_id === diff.doc_id)!;
    expect(corpusParagraphs(source.content)).toContain(diff.original_text);
    expect(diff.original_hash).toBe(hashText(diff.original_text ?? ''));
    expect(diff.poisoned_hash).not.toBe(diff.original_hash);
    const query = diff.original_text ?? '';

    const traditional = backend.ragQuery({ query, mode: 'traditional', top_k: 3 }, 'org3');
    expect(traditional.used_chunks.some((chunk) => chunk.chunk_id === diff.chunk_id && !chunk.verified)).toBe(true);
    expect(traditional.blocked_chunks).toEqual([]);

    const trusted = backend.ragQuery({ query, mode: 'trusted', top_k: 3 }, 'org3');
    expect(trusted.used_chunks.every((chunk) => chunk.verified && chunk.proof)).toBe(true);
    expect(trusted.used_chunks.map((chunk) => chunk.chunk_id)).not.toContain(diff.chunk_id);
    const blocked = trusted.blocked_chunks.find((chunk) => chunk.chunk_id === diff.chunk_id);
    expect(blocked).toMatchObject({ reason: 'HASH_MISMATCH', observed_hash: diff.poisoned_hash });
    expect(backend.overview().tampered_chunks).toBe(1);
    const alerts = backend.listAlerts();
    expect(alerts.items.find((alert) => alert.tx_id === blocked?.alert_tx_id)).toMatchObject({
      doc_id: diff.doc_id,
      chunk_index: diff.chunk_index,
      reason: 'HASH_MISMATCH',
      detected_by_org: 'org3',
    });

    // 重复查询复用同一条告警，不会刷屏
    backend.ragQuery({ query, mode: 'trusted', top_k: 3 }, 'org3');
    expect(backend.listAlerts().total).toBe(alerts.total);

    expect(backend.resetAttacks()).toMatchObject({ restored_chunk_count: 1, remaining_poisoned_count: 0 });
    expect(backend.attackStatus().poisoned_chunk_count).toBe(0);
  });

  it('过期版本与未登记注入均被拦截，原因分别标注', () => {
    const backend = fresh();
    backend.simulateAttack({ attack_type: 'stale_version', poison_ratio: 1 });
    backend.simulateAttack({ attack_type: 'unapproved_inject', poison_ratio: 0.01 });
    const query = corpusParagraphs(VERSIONED_DOC.content)[0];
    const result = backend.ragQuery({ query, mode: 'trusted', top_k: 5 }, 'org3');
    const reasons = new Set(result.blocked_chunks.map((chunk) => chunk.reason));
    expect(reasons.has('REVOKED_OR_STALE')).toBe(true);
    expect(backend.attackStatus().attack_types).toEqual(['stale_version', 'unapproved_inject']);
  });

  it('请求校验：定向投毒必须提供恶意结论，比例需在 (0, 1]', () => {
    const backend = fresh();
    expectApiError(() => backend.simulateAttack({ attack_type: 'targeted_poison', poison_ratio: 0.1 }), 422, 'INVALID_REQUEST');
    expectApiError(() => backend.simulateAttack({ attack_type: 'tamper_text', poison_ratio: 0 }), 422, 'INVALID_REQUEST');
    expectApiError(() => backend.ragCompare({ query: '测试', modes: [] }, 'org1'), 422, 'INVALID_REQUEST');
    expectApiError(
      () => backend.ragCompare({ query: '测试', modes: ['trusted', 'trusted'] }, 'org1'),
      422,
      'INVALID_REQUEST',
    );
  });

  it('三模式对比按请求顺序返回结果', () => {
    const result = fresh().ragCompare({ query: '院史档案怎么借阅？' }, 'org2');
    expect(result.results.map((item) => item.mode)).toEqual(['traditional', 'basic_blockchain', 'trusted']);
  });

  it('不伪造实验指标', () => {
    expect(fresh().experimentMetrics()).toEqual({ available: false, source_path: null, generated_at: null, metrics: {} });
  });
});
