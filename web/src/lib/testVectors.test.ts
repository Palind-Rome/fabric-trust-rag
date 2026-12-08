import { describe, expect, it } from 'vitest';
import shared from '../../../docs/test-vectors.json';
import { formatChunkId, hashText, merkleRoot, normalizeText } from './crypto';

// 与 Go 链码 / Gateway、Python RAG 后端共用同一份测试向量，保证三端计算逐字节一致。
describe('跨语言共享测试向量（docs/test-vectors.json）', () => {
  for (const vector of shared.vectors) {
    it(vector.name, () => {
      for (const chunk of vector.chunks) {
        expect(normalizeText(chunk.raw_text)).toBe(chunk.normalized_text);
        expect(hashText(chunk.raw_text)).toBe(chunk.sha256);
        expect(formatChunkId(vector.doc_id, vector.version, chunk.chunk_index)).toBe(chunk.chunk_id);
      }
      const leaves = vector.chunks.map((chunk) => chunk.sha256);
      expect(merkleRoot(leaves)).toBe(vector.merkle_root);
      expect(`${vector.doc_id}:${vector.version}:${vector.merkle_root}`).toBe(vector.signing_payload);

      const tamper = vector.negative_tamper_case;
      if (tamper) {
        expect(normalizeText(tamper.tampered_raw_text)).toBe(tamper.tampered_normalized_text);
        expect(hashText(tamper.tampered_raw_text)).toBe(tamper.tampered_sha256);
        const tampered = [...leaves];
        tampered[tamper.chunk_index] = tamper.tampered_sha256;
        expect(merkleRoot(tampered)).not.toBe(vector.merkle_root);
      }
    });
  }
});
