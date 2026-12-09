/**
 * 与 RAG 后端（services/rag-backend/app/crypto）逐字节一致的确定性哈希工具：
 * 文本规范化 → SHA-256 → 二叉 Merkle 根 → 切片 ID。
 *
 * SHA-256 采用纯 TypeScript 同步实现，不依赖 WebCrypto，
 * 因此在通过局域网 IP 访问（非安全上下文）的演示环境中同样可用。
 */

// Python str.strip() 去除的空白字符集合（与 JS trim() 不同：包含 \x1c-\x1f 与 \x85，但不包含 \uFEFF）
const PY_WHITESPACE =
  '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_STRIP = new RegExp(`^[${PY_WHITESPACE}]+|[${PY_WHITESPACE}]+$`, 'g');

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** NFC 规范化 → 统一换行为 \n → 去除首尾空白（语义同 Python `normalize_text`）。 */
export function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(PY_STRIP, '');
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** 计算任意字节序列的 SHA-256 摘要（32 字节）。 */
export function sha256Bytes(message: Uint8Array): Uint8Array {
  const length = message.length;
  const paddedLength = Math.ceil((length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(length / 0x20000000));
  view.setUint32(paddedLength - 4, (length * 8) >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  const digest = new Uint8Array(32);
  const out = new DataView(digest.buffer);
  h.forEach((word, i) => out.setUint32(i * 4, word));
  return digest;
}

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** UTF-8 字符串或原始字节的小写十六进制 SHA-256。 */
export function sha256Hex(data: string | Uint8Array): string {
  return bytesToHex(sha256Bytes(typeof data === 'string' ? encoder.encode(data) : data));
}

/** 规范化后再计算 SHA-256（语义同 Python `hash_text`），用于切片哈希核验。 */
export function hashText(text: string): string {
  return sha256Hex(normalizeText(text));
}

function assertSha256Hex(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SHA256_HEX.test(normalized)) {
    throw new TypeError(`${label} 不是合法的 SHA-256 十六进制串：${value}`);
  }
  return normalized;
}

/**
 * 按切片顺序构建标准二叉 Merkle 树并返回根哈希：
 * 父节点 = SHA-256(左子节点字节 ‖ 右子节点字节)，奇数层复制末节点，单叶子时根即叶子。
 */
export function merkleRoot(leafHashes: readonly string[]): string {
  const levels = merkleLevels(leafHashes);
  return levels[levels.length - 1][0];
}

/** 两个子节点合并为父节点：SHA-256(左 32 字节 ‖ 右 32 字节)。 */
export function hashPair(left: string, right: string): string {
  const pair = new Uint8Array(64);
  pair.set(hexToBytes(assertSha256Hex(left, '左子节点')), 0);
  pair.set(hexToBytes(assertSha256Hex(right, '右子节点')), 32);
  return sha256Hex(pair);
}

/**
 * Merkle 树的全部层级：levels[0] 为叶子层，最后一层只有根。
 * 每层保存配对前的节点；节点数为奇数时末节点与自身配对（不在层内重复存储）。
 */
export function merkleLevels(leafHashes: readonly string[]): string[][] {
  if (leafHashes.length === 0) throw new RangeError('leafHashes 不能为空');
  const levels = [leafHashes.map((leaf, index) => assertSha256Hex(leaf, `第 ${index} 个叶子哈希`))];
  while (levels[levels.length - 1].length > 1) {
    const level = levels[levels.length - 1];
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(hashPair(level[i], level[i + 1] ?? level[i]));
    levels.push(next);
  }
  return levels;
}

export interface MerkleProofStep {
  /** 当前节点所在层（0 为叶子层）。 */
  level: number;
  node: string;
  sibling: string;
  /** 兄弟节点在左侧还是右侧；`self` 表示奇数层末节点与自身配对。 */
  position: 'left' | 'right' | 'self';
  parent: string;
}

/** 第 index 个叶子到根的 Merkle 证明路径，可逐层复算验证。 */
export function merkleProof(leafHashes: readonly string[], index: number): MerkleProofStep[] {
  const levels = merkleLevels(leafHashes);
  if (!Number.isInteger(index) || index < 0 || index >= levels[0].length) {
    throw new RangeError(`切片序号 ${index} 超出范围`);
  }
  const steps: MerkleProofStep[] = [];
  for (let level = 0; level < levels.length - 1; level++) {
    const position = index >> level;
    const nodes = levels[level];
    const isRight = position % 2 === 1;
    const siblingIndex = isRight ? position - 1 : position + 1;
    const hasSibling = siblingIndex < nodes.length;
    steps.push({
      level,
      node: nodes[position],
      sibling: hasSibling ? nodes[siblingIndex] : nodes[position],
      position: !hasSibling ? 'self' : isRight ? 'left' : 'right',
      parent: levels[level + 1][position >> 1],
    });
  }
  return steps;
}

/** 规范切片 ID：`{doc_id}#v{version}#{chunk_index}`。 */
export function formatChunkId(docId: string, version: number, chunkIndex: number): string {
  const cleanDocId = docId.trim();
  if (!cleanDocId || /[\r\n]/.test(cleanDocId)) throw new TypeError('docId 必须是非空的单行字符串');
  if (!Number.isInteger(version) || version < 1) throw new RangeError('version 必须是正整数');
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) throw new RangeError('chunkIndex 必须是非负整数');
  return `${cleanDocId}#v${version}#${chunkIndex}`;
}
