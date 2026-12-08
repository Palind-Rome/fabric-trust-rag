import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import { getSampleEvidence, SAMPLE_SIZE } from '../src/components/attack/attackSamples.ts';

const domains = ['medical', 'education'];
const kinds = ['tamper_text', 'unapproved_inject', 'stale_version', 'targeted_poison'];

test('每个比例显示其在 20 条样例中对应的唯一切片，重复查看结果一致', () => {
  assert.equal(SAMPLE_SIZE, 20);
  for (const domain of domains) {
    for (const kind of kinds) {
      const all = getSampleEvidence(domain, kind, 30);
      for (const [percent, count] of [[5, 1], [10, 2], [15, 3], [20, 4], [25, 5], [30, 6]]) {
        const rows = getSampleEvidence(domain, kind, percent);
        assert.equal(rows.length, count);
        assert.equal(new Set(rows.map(row => row.chunkId)).size, count);
        assert.deepEqual(rows, all.slice(0, count));
      }
    }
  }
});

test('每条 SHA-256 可从对应的展示文本独立复算', () => {
  function digest(text) {
    const normalized = text.normalize('NFC').replace(/\r\n?/g, '\n').trim();
    return createHash('sha256').update(normalized, 'utf8').digest('hex');
  }
  for (const domain of domains) {
    for (const kind of kinds) {
      for (const row of getSampleEvidence(domain, kind, 30)) {
        assert.match(row.chunkId, /^.+#v[1-9]\d*#\d+$/);
        assert.equal(row.beforeHash, row.before === null ? null : digest(row.before));
        assert.equal(row.afterHash, digest(row.after));
      }
    }
  }
});

test('区分文本不匹配、待审核、旧版和缺失原记录', () => {
  for (const domain of domains) {
    for (const row of getSampleEvidence(domain, 'tamper_text', 30)) {
      assert.equal(row.reason, 'HASH_MISMATCH');
      assert.notEqual(row.beforeHash, row.afterHash);
    }
    for (const [kind, reason] of [
      ['unapproved_inject', 'NOT_APPROVED'],
      ['stale_version', 'REVOKED_OR_STALE'],
    ]) {
      for (const row of getSampleEvidence(domain, kind, 30)) {
        assert.equal(row.reason, reason);
        assert.equal(row.before, row.after);
      }
    }
    for (const row of getSampleEvidence(domain, 'targeted_poison', 30)) {
      assert.equal(row.reason, 'UNREGISTERED');
      assert.equal(row.before, null);
      assert.equal(row.beforeHash, null);
    }
  }
});

test('拒绝六档以外的比例', () => {
  for (const percent of [0, 0.05, 12, 35, NaN]) {
    assert.throws(() => getSampleEvidence('medical', 'tamper_text', percent), RangeError);
  }
});
