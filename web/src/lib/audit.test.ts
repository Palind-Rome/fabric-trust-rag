import { describe, expect, it } from 'vitest';
import type { DocumentRecord } from '../types/api';
import { compareVersions, differingChars, hashDiff } from './audit';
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
