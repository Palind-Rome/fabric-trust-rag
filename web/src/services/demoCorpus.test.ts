import { describe, expect, it } from 'vitest';
import sourceDocuments from '../../../experiments/datasets/documents.json';
import sourceQa from '../../../experiments/datasets/qa_benchmark.json';
import copiedDocuments from '../data/corpus/documents.json';
import copiedQa from '../data/corpus/qa_benchmark.json';
import { CORPUS_DOCUMENTS, CORPUS_QA, parseCorpusDocuments } from './demoCorpus';
import { DEMO_SEED, corpusParagraphs, type SeedStep } from './mockData';

type RegisterStep = Extract<SeedStep, { op: 'register' }>;
type AlertStep = Extract<SeedStep, { op: 'alert' }>;

describe('#28 语料同步副本', () => {
  it('web/src/data/corpus 与 experiments/datasets 内容一致（不一致时在 web/ 下运行 npm run sync-corpus）', () => {
    expect(copiedDocuments).toEqual(sourceDocuments);
    expect(copiedQa).toEqual(sourceQa);
  });

  it('文档 ID 唯一，QA 关联的文档都存在', () => {
    const ids = new Set(CORPUS_DOCUMENTS.map((doc) => doc.doc_id));
    expect(ids.size).toBe(CORPUS_DOCUMENTS.length);
    for (const item of CORPUS_QA) expect(ids.has(item.expected_doc_id)).toBe(true);
  });

  it('字段缺失或机构非法时快速失败', () => {
    expect(() => parseCorpusDocuments([])).toThrow(/为空/);
    expect(() => parseCorpusDocuments([{ doc_id: 'a', title: 't', domain: 'd', org_id: 'org9', content: 'c' }])).toThrow(/org_id/);
    expect(() => parseCorpusDocuments([{ doc_id: 'a', title: '', domain: 'd', org_id: 'org1', content: 'c' }])).toThrow(/title/);
  });
});

describe('演示剧本只使用语料内容', () => {
  const registers = DEMO_SEED.filter((step): step is RegisterStep => step.op === 'register');

  it('每篇语料按原归属机构登记，切片均为原文段落，最新版本为完整原文', () => {
    for (const doc of CORPUS_DOCUMENTS) {
      const paragraphs = corpusParagraphs(doc.content);
      const steps = registers.filter((step) => step.docId === doc.doc_id);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect([step.org, step.title, step.domain]).toEqual([doc.org_id, doc.title, doc.domain]);
        expect(step.chunks).toEqual(paragraphs.slice(0, step.chunks.length));
      }
      expect(steps.at(-1)?.chunks).toEqual(paragraphs);
    }
    expect(registers.every((step) => CORPUS_DOCUMENTS.some((doc) => doc.doc_id === step.docId))).toBe(true);
  });

  it('历史告警的错误结论取自 QA 评测集', () => {
    const alerts = DEMO_SEED.filter((step): step is AlertStep => step.op === 'alert');
    expect(alerts.map((alert) => alert.reason)).toEqual(['HASH_MISMATCH', 'UNREGISTERED']);
    for (const alert of alerts) {
      const source = CORPUS_QA.find((item) => alert.observedText.includes(item.poison_target_claim));
      expect(source).toBeDefined();
      expect(alert.query).toBe(source?.question);
    }
  });
});
