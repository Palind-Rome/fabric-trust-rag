import { describe, expect, it } from 'vitest';
import { formatChunkId, hashText, merkleRoot, normalizeText, sha256Hex } from './crypto';

// 以下标准向量由后端 services/rag-backend/app/crypto/{hashing,merkle}.py 直接计算得出，
// 用于保证前端与 Python 服务的规范化、SHA-256 与 Merkle 计算逐字节一致。
const BACKEND_VECTORS = [
  {
    text: '院史目录可在一层阅览区查阅。',
    normalized: '院史目录可在一层阅览区查阅。',
    hash: '52c46cc98534539df289415d9f9968b87820f172c91595ef58845016fb00eb99',
  },
  {
    text: '  Cafe\u0301\r\n第二行\r第三行  ',
    normalized: 'Caf\u00e9\n第二行\n第三行',
    hash: '6dba6070984ec7d9f9bca456ed72da62a0c70e6ca59dedf01400062768fb526f',
  },
  {
    text: '\x85\u3000前后空白\u00a0\x1f',
    normalized: '前后空白',
    hash: 'fe156104707032a5df558baff6cd34516beea6d8fce762a21ea82464258707d7',
  },
  {
    text: '\ufeff带BOM',
    normalized: '\ufeff带BOM',
    hash: '1313ee23f2814d8677ecf180cac760f4d937167d7f54573970d2a317dbb7a0db',
  },
] as const;

const BACKEND_ROOTS: Record<number, string> = {
  1: '52c46cc98534539df289415d9f9968b87820f172c91595ef58845016fb00eb99',
  2: 'c7f26657dbcb176a2e86fd4ab034ea23ba4116fe7db53a17d47f8e23c864db83',
  3: 'cc234ca2ee4e0b56ae2e882b3618be2e2b21d395e0e8af4090be9e907c895df8',
  4: 'e2194a21b11c7e0f994bef9cd4adf51d831d8c368d9e856042d99cfe0ff1fe5b',
};

describe('与后端一致的确定性哈希', () => {
  it('规范化文本与 Python normalize_text 一致（NFC、换行、Python 空白集合）', () => {
    for (const vector of BACKEND_VECTORS) expect(normalizeText(vector.text)).toBe(vector.normalized);
  });

  it('切片哈希与 Python hash_text 一致', () => {
    for (const vector of BACKEND_VECTORS) expect(hashText(vector.text)).toBe(vector.hash);
  });

  it('Merkle 根与 Python compute_merkle_root 一致（含奇数层复制末节点）', () => {
    const leaves = BACKEND_VECTORS.map((vector) => vector.hash);
    for (const count of [1, 2, 3, 4]) expect(merkleRoot(leaves.slice(0, count))).toBe(BACKEND_ROOTS[count]);
  });

  it('切片 ID 格式与 Python format_chunk_id 一致', () => {
    expect(formatChunkId('doc-a', 2, 7)).toBe('doc-a#v2#7');
  });
});

describe('纯 TypeScript SHA-256', () => {
  it('空输入得到标准摘要', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('覆盖分块边界的输入与 WebCrypto 结果一致', async () => {
    for (const length of [1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 131 + length) % 256);
      const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      expect(sha256Hex(bytes)).toBe(Array.from(expected, (b) => b.toString(16).padStart(2, '0')).join(''));
    }
  });
});

describe('输入校验（快速失败）', () => {
  it('拒绝空叶子与非法哈希', () => {
    expect(() => merkleRoot([])).toThrow(RangeError);
    expect(() => merkleRoot(['not-a-hash'])).toThrow(TypeError);
  });

  it('拒绝非法切片 ID 参数', () => {
    expect(() => formatChunkId(' ', 1, 0)).toThrow(TypeError);
    expect(() => formatChunkId('doc', 0, 0)).toThrow(RangeError);
    expect(() => formatChunkId('doc', 1, -1)).toThrow(RangeError);
  });
});
