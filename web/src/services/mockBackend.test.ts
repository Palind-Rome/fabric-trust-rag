import { describe, expect, it } from 'vitest';
import { hashText, merkleRoot } from '../lib/crypto';
import { ApiError } from './errors';
import { MockBackend } from './mockBackend';

const fresh = () => new MockBackend({ now: () => new Date('2026-12-08T00:00:00Z') });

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
      block_height: 16,
      active_orgs: 3,
      documents: { total: 5, approved: 2, pending: 2, rejected: 1, revoked: 0 },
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

  it('保留版本演进：旧版吊销、新版批准', () => {
    const versions = fresh().documentHistory('hospital-archive-guide').versions;
    expect(versions.map((record) => [record.version, record.status])).toEqual([
      [1, 'REVOKED'],
      [2, 'APPROVED'],
    ]);
  });
});

describe('多机构背书规则', () => {
  it('达到 k-of-n 门槛后自动批准', () => {
    const backend = fresh();
    const result = backend.approveDocument('clinical-records-sharing', { version: 1, comment: '复核通过' }, 'org3');
    expect(result.document.status).toBe('APPROVED');
    expect(result.document.approvals.map((vote) => vote.org_id)).toEqual(['org2', 'org3']);
    expect(result.block_number).toBe(17);
  });

  it('拒绝无审核角色、自我背书、重复投票与身份不一致', () => {
    const backend = fresh();
    expectApiError(() => backend.approveDocument('clinical-records-sharing', { version: 1 }, 'org1'), 403, 'FORBIDDEN');
    expectApiError(() => backend.approveDocument('blockchain-course-lab', { version: 1 }, 'org2'), 403, 'FORBIDDEN');
    expectApiError(() => backend.approveDocument('clinical-records-sharing', { version: 1 }, 'org2'), 409, 'CONFLICT');
    expectApiError(
      () => backend.approveDocument('clinical-records-sharing', { version: 1, org_id: 'org3' }, 'org2'),
      400,
      'INVALID_REQUEST',
    );
    expectApiError(() => backend.approveDocument('missing-doc', { version: 1 }, 'org3'), 404, 'NOT_FOUND');
  });

  it('仅审计机构可吊销已批准版本', () => {
    const backend = fresh();
    expectApiError(() => backend.revokeDocument('campus-lab-safety', { version: 1 }, 'org2'), 403, 'FORBIDDEN');
    expect(backend.revokeDocument('campus-lab-safety', { version: 1, reason: '演示吊销' }, 'org3').document.status).toBe(
      'REVOKED',
    );
  });

  it('同一文档再次登记会生成新版本', () => {
    const backend = fresh();
    const created = backend.createDocument(
      { title: '院史档案借阅指引', domain: 'medical', content: '第一段。\n\n第二段。', org_id: 'org1', doc_id: 'hospital-archive-guide' },
      'org1',
    );
    expect(created).toMatchObject({ version: 3, status: 'PENDING', chunk_count: 2 });
    expect(created.chunk_hashes).toEqual([hashText('第一段。'), hashText('第二段。')]);
  });
});

describe('投毒攻防与检索期验真', () => {
  const query = '进入实验室前需要完成什么培训？';

  it('文本篡改：传统 RAG 被误导，可信 RAG 拦截并告警上链', () => {
    const backend = fresh();
    const attack = backend.simulateAttack({ attack_type: 'tamper_text', poison_ratio: 0.15 });
    expect(attack.diffs).toHaveLength(1);
    const [diff] = attack.diffs;
    expect(diff.chunk_id).toBe('campus-lab-safety#v1#0');
    expect(diff.original_hash).toBe(hashText(diff.original_text ?? ''));
    expect(diff.poisoned_hash).not.toBe(diff.original_hash);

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
      doc_id: 'campus-lab-safety',
      chunk_index: 0,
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
    backend.simulateAttack({ attack_type: 'unapproved_inject', poison_ratio: 0.15 });
    const result = backend.ragQuery({ query: '档案阅览时间是什么时候？', mode: 'trusted', top_k: 5 }, 'org3');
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
