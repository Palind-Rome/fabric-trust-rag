import { describe, expect, it } from 'vitest';
import { MockBackend } from '../services/mockBackend';
import type { AlertRecord, DocumentRecord } from '../types/api';
import { AUDIT_TX_PARAM, auditAlertHref, compareVersions, differingChars, findAlertByTx, hashDiff } from './audit';
import { hashText, merkleLevels, merkleProof, merkleRoot, hashPair } from './crypto';

describe('哈希逐字符比对', () => {
  it('合并连续片段并标出差异位置', () => {
    expect(hashDiff('abcdef', 'abXdeY')).toEqual([
      { text: 'ab', changed: false },
      { text: 'c', changed: true },
      { text: 'de', changed: false },
      { text: 'f', changed: true },
    ]);
    expect(differingChars('abcdef', 'abXdeY')).toBe(2);
  });

  it('没有链上哈希时整串视为差异', () => {
    expect(hashDiff('abc', '')).toEqual([{ text: 'abc', changed: true }]);
    expect(differingChars('abc', '')).toBe(3);
  });
});

describe('版本间切片变化', () => {
  const record = (hashes: string[]) => ({ chunk_hashes: hashes }) as DocumentRecord;

  it('区分未变、修改、新增与删除', () => {
    expect(compareVersions(record(['a', 'b', 'c']), record(['a', 'x', 'c', 'd']))).toEqual({
      changes: ['unchanged', 'modified', 'unchanged', 'added'],
      removed: 0,
    });
    expect(compareVersions(record(['a', 'b', 'c']), record(['a']))).toEqual({ changes: ['unchanged'], removed: 2 });
    expect(compareVersions(undefined, record(['a', 'b']))).toEqual({ changes: ['initial', 'initial'], removed: 0 });
  });
});

describe('Merkle 层级与证明路径', () => {
  const leaves = ['一', '二', '三'].map(hashText);

  it('层级的根与 merkleRoot 一致，奇数层末节点与自身配对', () => {
    const levels = merkleLevels(leaves);
    expect(levels.map((level) => level.length)).toEqual([3, 2, 1]);
    expect(levels[1][1]).toBe(hashPair(leaves[2], leaves[2]));
    expect(levels[2][0]).toBe(merkleRoot(leaves));
  });

  it('沿证明路径逐层复算可得到根', () => {
    for (let index = 0; index < leaves.length; index++) {
      const steps = merkleProof(leaves, index);
      let current = leaves[index];
      for (const step of steps) {
        expect(step.node).toBe(current);
        current = step.position === 'left' ? hashPair(step.sibling, current) : hashPair(current, step.sibling);
        expect(current).toBe(step.parent);
      }
      expect(current).toBe(merkleRoot(leaves));
    }
    expect(merkleProof(leaves, 2)[0].position).toBe('self');
    expect(() => merkleProof(leaves, 3)).toThrow(RangeError);
  });
});

describe('按告警交易 ID 定位', () => {
  const alert = (alert_id: string, tx_id: string): AlertRecord => ({
    alert_id,
    doc_id: 'doc-1',
    version: 1,
    chunk_index: 0,
    reason: 'HASH_MISMATCH',
    expected_hash: 'a'.repeat(64),
    observed_hash: 'b'.repeat(64),
    detected_by_org: 'org1',
    query_hash: null,
    timestamp: '2026-12-08T00:00:00Z',
    tx_id,
  });
  const alerts = [alert('alert-1', '9f3c0ab1'), alert('alert-2', 'd41e77c0')];

  it('忽略首尾空白与大小写匹配同一交易', () => {
    expect(findAlertByTx(alerts, 'd41e77c0')?.alert_id).toBe('alert-2');
    expect(findAlertByTx(alerts, '  9F3C0AB1\t')?.alert_id).toBe('alert-1');
  });

  it('空值或未知交易不匹配任何告警', () => {
    expect(findAlertByTx(alerts, '')).toBeUndefined();
    expect(findAlertByTx(alerts, '   ')).toBeUndefined();
    expect(findAlertByTx(alerts, '9f3c0ab')).toBeUndefined();
  });

  it('审计页链接可原样解析回交易 ID', () => {
    const href = auditAlertHref(' a71cd&x=1 ');
    expect(href.startsWith('/audit?')).toBe(true);
    expect(new URL(href, 'http://localhost').searchParams.get(AUDIT_TX_PARAM)).toBe('a71cd&x=1');
  });

  it('可信 RAG 拦截切片的 alert_tx_id 能定位到对应告警', () => {
    const backend = new MockBackend({ now: () => new Date('2026-12-08T00:00:00Z') });
    const [diff] = backend.simulateAttack({ attack_type: 'tamper_text', poison_ratio: 0.01 }).diffs;
    const trusted = backend.ragQuery({ query: diff.original_text ?? '', mode: 'trusted', top_k: 3 }, 'org3');
    const blocked = trusted.blocked_chunks.find((chunk) => chunk.chunk_id === diff.chunk_id);
    expect(blocked?.alert_tx_id).toBeTruthy();

    const txId = new URL(auditAlertHref(blocked?.alert_tx_id ?? ''), 'http://localhost').searchParams.get(AUDIT_TX_PARAM) ?? '';
    expect(findAlertByTx(backend.listAlerts().items, txId)).toMatchObject({
      doc_id: diff.doc_id,
      chunk_index: diff.chunk_index,
      reason: 'HASH_MISMATCH',
      detected_by_org: 'org3',
    });
  });
});
