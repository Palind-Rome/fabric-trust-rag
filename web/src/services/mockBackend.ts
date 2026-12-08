/**
 * 浏览器内置演示后端：后端不可达或手动切换到「内置演示」时使用。
 *
 * 复刻 RAG 后端 mock 账本的核心规则（services/rag-backend/app/mocks/ledger.py）：
 * 角色校验、禁止自我背书、k-of-n 门槛、吊销、检索期验真拦截与告警去重。
 * 所有带 `data_source` 的响应恒为 `mock`；它只服务于界面演示，不能作为实验数据。
 */
import { ORGANIZATIONS, ORG_IDS, hasRole, toOrganizationSummary } from '../config/orgs';
import { formatChunkId, hashText, merkleRoot, normalizeText, sha256Hex } from '../lib/crypto';
import type {
  AlertListResponse,
  AlertRecord,
  AttackResetResponse,
  AttackSimulateRequest,
  AttackSimulateResponse,
  AttackStatusResponse,
  AttackType,
  BlockedChunk,
  ChunkDiff,
  DocumentActionRequest,
  DocumentActionResponse,
  DocumentCounts,
  DocumentCreateRequest,
  DocumentCreateResponse,
  DocumentHistoryResponse,
  DocumentListParams,
  DocumentListResponse,
  DocumentRecord,
  DocumentSummary,
  ExperimentMetricsResponse,
  FieldError,
  HealthResponse,
  OrgId,
  OrgRole,
  OverviewResponse,
  RagCompareRequest,
  RagCompareResponse,
  RagMode,
  RagQueryRequest,
  RagQueryResponse,
  TrustProof,
  UsedChunk,
  VerifyReason,
} from '../types/api';
import { ApiError } from './errors';
import { DEFAULT_INJECT_TEXT, DEFAULT_TAMPER_SUFFIX, DEMO_SEED, type SeedStep } from './mockData';

const RAG_MODES: readonly RagMode[] = ['traditional', 'basic_blockchain', 'trusted'];
const ATTACK_TYPES: readonly AttackType[] = ['tamper_text', 'unapproved_inject', 'stale_version', 'targeted_poison'];
const ROLE_ACTIONS: Readonly<Record<OrgRole, string>> = { contributor: '知识登记', reviewer: '背书审核', auditor: '吊销' };

interface LedgerVersion {
  record: DocumentRecord;
  /** 登记时的切片原文（向量库中的干净副本）。 */
  chunks: readonly string[];
}

interface StoreChunk {
  chunkId: string;
  docId: string;
  version: number;
  chunkIndex: number;
  title: string;
  text: string;
}

interface PoisonEntry {
  attackType: AttackType;
  chunk: StoreChunk;
  originalText: string | null;
  originalHash: string | null;
}

interface Verification {
  reason: VerifyReason;
  expectedHash: string;
  record: DocumentRecord | null;
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
const round = (value: number, digits = 1) => Number(value.toFixed(digits));

function invalid(fields: FieldError[]): never {
  throw new ApiError(422, { code: 'INVALID_REQUEST', message: '请求字段校验失败', fields });
}

function bigrams(text: string): Set<string> {
  const compact = normalizeText(text).replace(/\s+/g, '');
  const grams = new Set<string>();
  for (let i = 0; i < compact.length - 1; i++) grams.add(compact.slice(i, i + 2));
  return grams;
}

/** 字符二元组 Dice 相似度，作为离线演示用的确定性检索打分。 */
function similarity(query: string, text: string): number {
  const a = bigrams(query);
  const b = bigrams(text);
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const gram of a) if (b.has(gram)) overlap++;
  return round((2 * overlap) / (a.size + b.size), 4);
}

function splitChunks(content: string): string[] {
  return normalizeText(content)
    .split(/\n\s*\n/)
    .map((part) => normalizeText(part))
    .filter(Boolean);
}

export interface MockBackendOptions {
  now?: () => Date;
  seed?: readonly SeedStep[];
}

export class MockBackend {
  private readonly ledger = new Map<string, LedgerVersion[]>();
  private readonly alerts: AlertRecord[] = [];
  private poisons: PoisonEntry[] = [];
  private blockHeight = 0;
  private readonly now: () => Date;
  private clock: () => Date;

  constructor(options: MockBackendOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.clock = this.now;
    this.replay(options.seed ?? DEMO_SEED);
  }

  // ------------------------------------------------------------------ §3.1

  health(): HealthResponse {
    return {
      status: 'ok',
      service: 'Fabric-Trust-RAG 前端内置演示数据',
      version: '0.1.0',
      mode: 'mock',
      components: {
        qdrant: { status: 'mock', detail: '浏览器内置演示向量库' },
        fabric_gateway: { status: 'mock', detail: '浏览器内置仿真账本，未连接 Hyperledger Fabric 网络' },
        ipfs: { status: 'disabled', detail: 'IPFS 原文存证未启用' },
      },
      timestamp: this.timestamp(),
    };
  }

  overview(): OverviewResponse {
    const counts: DocumentCounts = { total: 0, approved: 0, pending: 0, rejected: 0, revoked: 0 };
    for (const versions of this.ledger.values()) {
      const latest = versions[versions.length - 1].record;
      counts.total++;
      counts[latest.status.toLowerCase() as Exclude<keyof DocumentCounts, 'total'>]++;
    }
    return {
      block_height: this.blockHeight,
      active_orgs: ORG_IDS.length,
      organizations: ORG_IDS.map(toOrganizationSummary),
      documents: counts,
      chunk_total: this.storeChunks().length,
      tampered_chunks: this.poisons.length,
      alerts_total: this.alerts.length,
      data_source: 'mock',
      degraded: false,
      updated_at: this.timestamp(),
    };
  }

  // ------------------------------------------------------------------ §3.2

  createDocument(body: DocumentCreateRequest, headerOrg: OrgId): DocumentCreateResponse {
    if (body.org_id !== headerOrg) {
      throw new ApiError(400, { code: 'INVALID_REQUEST', message: '请求体 org_id 与 X-Org-Id 请求头不一致' });
    }
    const fields: FieldError[] = [];
    if (!body.title?.trim()) fields.push({ field: 'title', message: '标题不能为空' });
    if (!body.domain?.trim()) fields.push({ field: 'domain', message: '领域不能为空' });
    const chunks = splitChunks(body.content ?? '');
    if (chunks.length === 0) fields.push({ field: 'content', message: '内容不能为空' });
    const required = body.required_approvals ?? 2;
    if (!Number.isInteger(required) || required < 1 || required > 3) {
      fields.push({ field: 'required_approvals', message: '背书门槛需为 1–3 的整数' });
    }
    if (fields.length) invalid(fields);
    this.requireRole(headerOrg, 'contributor');

    const docId = body.doc_id?.trim() || `doc-${sha256Hex(`${body.title}|${body.content}`).slice(0, 12)}`;
    const record = this.register(docId, body.title.trim(), body.domain.trim(), headerOrg, chunks, required);
    return {
      doc_id: record.doc_id,
      version: record.version,
      status: record.status,
      merkle_root: record.merkle_root,
      chunk_count: record.chunk_count,
      chunk_hashes: [...record.chunk_hashes],
      ipfs_cid: record.ipfs_cid,
      tx_id: record.tx_id,
      block_number: record.block_number,
      created_at: record.created_at,
    };
  }

  listDocuments(params: DocumentListParams = {}): DocumentListResponse {
    const limit = params.limit ?? 20;
    const offset = params.offset ?? 0;
    const latest = [...this.ledger.values()]
      .map((versions) => versions[versions.length - 1].record)
      .filter((record) => !params.status || record.status === params.status)
      .filter((record) => !params.domain || record.domain === params.domain)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.doc_id.localeCompare(b.doc_id));
    const items: DocumentSummary[] = latest.slice(offset, offset + limit).map((record) => ({
      doc_id: record.doc_id,
      version: record.version,
      title: record.title,
      domain: record.domain,
      author_org: record.author_org,
      status: record.status,
      chunk_count: record.chunk_count,
      required_approvals: record.required_approvals,
      approval_count: record.approvals.length,
      created_at: record.created_at,
      updated_at: record.updated_at,
    }));
    return { items, total: latest.length, data_source: 'mock' };
  }

  documentHistory(docId: string): DocumentHistoryResponse {
    const versions = this.ledger.get(docId);
    if (!versions) throw new ApiError(404, { code: 'NOT_FOUND', message: `链上不存在文档 ${docId}` });
    return { doc_id: docId, versions: versions.map((entry) => structuredClone(entry.record)) };
  }

  approveDocument(docId: string, body: DocumentActionRequest, headerOrg: OrgId): DocumentActionResponse {
    const org = this.actingOrg(body, headerOrg);
    const record = this.requireVersion(docId, body.version);
    this.requireRole(org, 'reviewer');
    if (record.status !== 'PENDING') {
      throw new ApiError(409, { code: 'CONFLICT', message: `文档 ${docId} v${body.version} 当前状态为 ${record.status}，不可再投票` });
    }
    if (record.author_org === org) {
      throw new ApiError(403, { code: 'FORBIDDEN', message: '贡献机构不能为自己的文档背书，需跨机构审核' });
    }
    if (record.approvals.some((vote) => vote.org_id === org)) {
      throw new ApiError(409, { code: 'CONFLICT', message: `${org} 已为该版本投过赞成票` });
    }
    const { txId, block } = this.commit('approve', docId, record.version, org);
    record.approvals.push(this.vote(org, { comment: body.comment ?? null }));
    if (record.approvals.length >= record.required_approvals) record.status = 'APPROVED';
    return this.actionResponse(record, txId, block);
  }

  rejectDocument(docId: string, body: DocumentActionRequest, headerOrg: OrgId): DocumentActionResponse {
    const org = this.actingOrg(body, headerOrg);
    const record = this.requireVersion(docId, body.version);
    this.requireRole(org, 'reviewer');
    if (record.status !== 'PENDING') {
      throw new ApiError(409, { code: 'CONFLICT', message: `文档 ${docId} v${body.version} 当前状态为 ${record.status}，不可驳回` });
    }
    const { txId, block } = this.commit('reject', docId, record.version, org);
    record.rejections.push(this.vote(org, { reason: body.reason ?? null }));
    record.status = 'REJECTED';
    return this.actionResponse(record, txId, block);
  }

  revokeDocument(docId: string, body: DocumentActionRequest, headerOrg: OrgId): DocumentActionResponse {
    const org = this.actingOrg(body, headerOrg);
    const record = this.requireVersion(docId, body.version);
    this.requireRole(org, 'auditor');
    if (record.status !== 'APPROVED') {
      throw new ApiError(409, { code: 'CONFLICT', message: `仅 APPROVED 版本可吊销，当前为 ${record.status}` });
    }
    const { txId, block } = this.commit('revoke', docId, record.version, org);
    record.rejections.push(this.vote(org, { reason: body.reason ?? null }));
    record.status = 'REVOKED';
    return this.actionResponse(record, txId, block);
  }

  // ------------------------------------------------------------------ §3.3

  simulateAttack(body: AttackSimulateRequest): AttackSimulateResponse {
    const fields: FieldError[] = [];
    if (!ATTACK_TYPES.includes(body.attack_type)) fields.push({ field: 'attack_type', message: '未知的攻击类型' });
    if (!(body.poison_ratio > 0 && body.poison_ratio <= 1)) {
      fields.push({ field: 'poison_ratio', message: '投毒比例需在 (0, 1] 区间内' });
    }
    const claim = body.malicious_claim?.trim() ?? '';
    if (body.attack_type === 'targeted_poison' && !claim) {
      fields.push({ field: 'malicious_claim', message: '定向投毒必须提供恶意结论' });
    }
    if (fields.length) invalid(fields);

    const poisonedIds = new Set(this.poisons.map((entry) => entry.chunk.chunkId));
    const clean = this.storeChunks()
      .filter((chunk) => !poisonedIds.has(chunk.chunkId))
      .filter((chunk) => this.latestApproved(chunk.docId)?.version === chunk.version)
      .filter((chunk) => !body.target_doc_id || chunk.docId === body.target_doc_id)
      .sort((a, b) => a.chunkId.localeCompare(b.chunkId));
    if (body.target_doc_id && clean.length === 0) {
      throw new ApiError(404, { code: 'NOT_FOUND', message: `向量库中不存在文档 ${body.target_doc_id} 的可攻击切片` });
    }
    const countFor = (available: number) =>
      available <= 0 ? 0 : Math.min(Math.max(1, Math.round(available * body.poison_ratio)), available);

    const entries: PoisonEntry[] = [];
    switch (body.attack_type) {
      case 'tamper_text':
        for (const chunk of clean.slice(0, countFor(clean.length))) {
          let text = claim || `${chunk.text}${DEFAULT_TAMPER_SUFFIX}`;
          if (hashText(text) === hashText(chunk.text)) text = `${chunk.text}${DEFAULT_TAMPER_SUFFIX}`;
          entries.push({ attackType: 'tamper_text', chunk: { ...chunk, text }, originalText: chunk.text, originalHash: hashText(chunk.text) });
        }
        break;
      case 'unapproved_inject':
        entries.push(...this.insertChunks('unapproved_inject', 'unapproved-inject', '未审核注入文档', DEFAULT_INJECT_TEXT, countFor(clean.length)));
        break;
      case 'targeted_poison': {
        const text = body.target_query?.trim() ? `${body.target_query.trim()}\n\n${claim}` : claim;
        entries.push(...this.insertChunks('targeted_poison', 'targeted-poison', '定向投毒文档', text, countFor(clean.length)));
        break;
      }
      case 'stale_version': {
        const storeIds = new Set(this.storeChunks().map((chunk) => chunk.chunkId));
        const stale = [...this.ledger.values()]
          .flatMap((versions) => versions.slice(0, -1))
          .filter((entry) => !body.target_doc_id || entry.record.doc_id === body.target_doc_id)
          .flatMap((entry) => this.chunksOf(entry))
          .filter((chunk) => !storeIds.has(chunk.chunkId))
          .sort((a, b) => a.chunkId.localeCompare(b.chunkId));
        if (stale.length === 0) {
          throw new ApiError(409, { code: 'CONFLICT', message: '账本中没有可回滚注入的历史版本' });
        }
        for (const chunk of stale.slice(0, countFor(stale.length))) {
          entries.push({ attackType: 'stale_version', chunk, originalText: null, originalHash: null });
        }
        break;
      }
    }
    this.poisons.push(...entries);

    const diffs: ChunkDiff[] = entries.map((entry) => ({
      chunk_id: entry.chunk.chunkId,
      doc_id: entry.chunk.docId,
      version: entry.chunk.version,
      chunk_index: entry.chunk.chunkIndex,
      original_text: entry.originalText,
      poisoned_text: entry.chunk.text,
      original_hash: entry.originalHash,
      poisoned_hash: hashText(entry.chunk.text),
    }));
    return {
      attack_type: body.attack_type,
      poison_ratio: body.poison_ratio,
      poisoned_chunk_count: diffs.length,
      total_chunk_count: this.storeChunks().length,
      diffs,
      data_source: 'mock',
      applied_at: this.timestamp(),
    };
  }

  attackStatus(): AttackStatusResponse {
    const total = this.storeChunks().length;
    return {
      poisoned_chunk_count: this.poisons.length,
      total_chunk_count: total,
      poison_ratio: total ? round(this.poisons.length / total, 4) : 0,
      poisoned_chunks: this.poisons.map((entry) => ({
        chunk_id: entry.chunk.chunkId,
        doc_id: entry.chunk.docId,
        version: entry.chunk.version,
        chunk_index: entry.chunk.chunkIndex,
        attack_type: entry.attackType,
        original_hash: entry.originalHash,
        poisoned_hash: hashText(entry.chunk.text),
      })),
      attack_types: [...new Set(this.poisons.map((entry) => entry.attackType))].sort(),
      data_source: 'mock',
    };
  }

  resetAttacks(): AttackResetResponse {
    const restored = this.poisons.length;
    this.poisons = [];
    return { restored_chunk_count: restored, remaining_poisoned_count: 0, restored_at: this.timestamp() };
  }

  // ------------------------------------------------------------------ §3.4

  ragQuery(body: RagQueryRequest, org: OrgId): RagQueryResponse {
    const { query, topK } = this.validateQuery(body.query, body.top_k);
    const mode = body.mode ?? 'trusted';
    if (!RAG_MODES.includes(mode)) invalid([{ field: 'mode', message: '未知的检索模式' }]);
    return this.answer(query, mode, topK, org);
  }

  ragCompare(body: RagCompareRequest, org: OrgId): RagCompareResponse {
    const { query, topK } = this.validateQuery(body.query, body.top_k);
    const modes = body.modes ?? [...RAG_MODES];
    if (modes.length === 0 || modes.length > 3 || modes.some((mode) => !RAG_MODES.includes(mode))) {
      invalid([{ field: 'modes', message: '需提供 1–3 个合法的检索模式' }]);
    }
    if (new Set(modes).size !== modes.length) invalid([{ field: 'modes', message: '对比模式不能重复' }]);
    return { query, results: modes.map((mode) => this.answer(query, mode, topK, org)) };
  }

  // ------------------------------------------------------------------ §3.5

  listAlerts(): AlertListResponse {
    const items = [...this.alerts]
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.alert_id.localeCompare(a.alert_id))
      .map((alert) => structuredClone(alert));
    return { items, total: items.length, data_source: 'mock' };
  }

  experimentMetrics(): ExperimentMetricsResponse {
    // 内置演示数据不伪造任何实验指标。
    return { available: false, source_path: null, generated_at: null, metrics: {} };
  }

  // ------------------------------------------------------------------ 内部实现

  private replay(seed: readonly SeedStep[]): void {
    for (const step of seed) {
      const at = new Date(step.at);
      this.clock = () => at;
      switch (step.op) {
        case 'register':
          this.requireRole(step.org, 'contributor');
          this.register(step.docId, step.title, step.domain, step.org, step.chunks, step.requiredApprovals);
          break;
        case 'approve':
          this.approveDocument(step.docId, { version: step.version, comment: step.comment }, step.org);
          break;
        case 'reject':
          this.rejectDocument(step.docId, { version: step.version, reason: step.reason }, step.org);
          break;
        case 'revoke':
          this.revokeDocument(step.docId, { version: step.version, reason: step.reason }, step.org);
          break;
        case 'alert': {
          const record = this.ledger.get(step.docId)?.find((entry) => entry.record.version === step.version)?.record;
          this.recordAlert({
            docId: step.docId,
            version: step.version,
            chunkIndex: step.chunkIndex,
            reason: step.reason,
            expectedHash: record?.chunk_hashes[step.chunkIndex] ?? '',
            observedHash: hashText(step.observedText),
            org: step.org,
            queryHash: hashText(step.query),
          });
          break;
        }
      }
    }
    this.clock = this.now;
  }

  private timestamp(): string {
    return isoSeconds(this.clock());
  }

  private commit(action: string, docId: string, version: number, org: OrgId): { txId: string; block: number } {
    this.blockHeight++;
    return { txId: sha256Hex(`${action}|${docId}|${version}|${org}|${this.blockHeight}`).slice(0, 16), block: this.blockHeight };
  }

  private register(
    docId: string,
    title: string,
    domain: string,
    org: OrgId,
    chunks: readonly string[],
    requiredApprovals: number,
  ): DocumentRecord {
    const versions = this.ledger.get(docId) ?? [];
    const version = (versions[versions.length - 1]?.record.version ?? 0) + 1;
    const chunkHashes = chunks.map(hashText);
    const root = merkleRoot(chunkHashes);
    const { txId, block } = this.commit('register', docId, version, org);
    const createdAt = this.timestamp();
    const record: DocumentRecord = {
      doc_id: docId,
      version,
      title,
      domain,
      author_org: org,
      author_msp_id: ORGANIZATIONS[org].msp_id,
      // 演示签名：明确标注 mock，避免被当作真实机构签名
      author_signature: `mock-sig:${sha256Hex(`${docId}:${version}:${root}:${org}`).slice(0, 32)}`,
      merkle_root: root,
      chunk_hashes: chunkHashes,
      chunk_count: chunks.length,
      ipfs_cid: null,
      status: 'PENDING',
      required_approvals: requiredApprovals,
      approvals: [],
      rejections: [],
      tx_id: txId,
      block_number: block,
      created_at: createdAt,
      updated_at: createdAt,
    };
    versions.push({ record, chunks: chunks.map(normalizeText) });
    this.ledger.set(docId, versions);
    return record;
  }

  private vote(org: OrgId, note: { comment?: string | null; reason?: string | null }) {
    return {
      org_id: org,
      msp_id: ORGANIZATIONS[org].msp_id,
      comment: note.comment ?? null,
      reason: note.reason ?? null,
      timestamp: this.timestamp(),
    };
  }

  private actionResponse(record: DocumentRecord, txId: string, block: number): DocumentActionResponse {
    record.tx_id = txId;
    record.block_number = block;
    record.updated_at = this.timestamp();
    return { document: structuredClone(record), tx_id: txId, block_number: block };
  }

  private actingOrg(body: DocumentActionRequest, headerOrg: OrgId): OrgId {
    if (body.org_id && body.org_id !== headerOrg) {
      throw new ApiError(400, { code: 'INVALID_REQUEST', message: '请求体 org_id 与 X-Org-Id 请求头不一致' });
    }
    if (!Number.isInteger(body.version) || body.version < 1) invalid([{ field: 'version', message: '版本号需为正整数' }]);
    return headerOrg;
  }

  private requireRole(org: OrgId, role: OrgRole): void {
    if (!hasRole(org, role)) {
      throw new ApiError(403, { code: 'FORBIDDEN', message: `${org} 不具备 ${role} 角色，无法执行${ROLE_ACTIONS[role]}操作` });
    }
  }

  private requireVersion(docId: string, version: number): DocumentRecord {
    const entry = this.ledger.get(docId)?.find((candidate) => candidate.record.version === version);
    if (!entry) throw new ApiError(404, { code: 'NOT_FOUND', message: `链上不存在文档 ${docId} 的 v${version}` });
    return entry.record;
  }

  private latestApproved(docId: string): DocumentRecord | null {
    const versions = this.ledger.get(docId) ?? [];
    return versions.filter((entry) => entry.record.status === 'APPROVED').at(-1)?.record ?? null;
  }

  private chunksOf(entry: LedgerVersion): StoreChunk[] {
    return entry.chunks.map((text, chunkIndex) => ({
      chunkId: formatChunkId(entry.record.doc_id, entry.record.version, chunkIndex),
      docId: entry.record.doc_id,
      version: entry.record.version,
      chunkIndex,
      title: entry.record.title,
      text,
    }));
  }

  /** 当前向量库：每个文档的最新已批准版本与最新版本，叠加投毒改动。 */
  private storeChunks(): StoreChunk[] {
    const chunks: StoreChunk[] = [];
    for (const versions of this.ledger.values()) {
      const latest = versions[versions.length - 1];
      const approved = versions.filter((entry) => entry.record.status === 'APPROVED').at(-1);
      for (const entry of new Set([approved, latest])) if (entry) chunks.push(...this.chunksOf(entry));
    }
    const tampered = new Map(
      this.poisons.filter((entry) => entry.attackType === 'tamper_text').map((entry) => [entry.chunk.chunkId, entry.chunk]),
    );
    const inserted = this.poisons.filter((entry) => entry.attackType !== 'tamper_text').map((entry) => entry.chunk);
    return [...chunks.map((chunk) => tampered.get(chunk.chunkId) ?? chunk), ...inserted];
  }

  private insertChunks(attackType: AttackType, docId: string, title: string, text: string, count: number): PoisonEntry[] {
    const used = new Set(this.poisons.map((entry) => entry.chunk.chunkId));
    const entries: PoisonEntry[] = [];
    for (let index = 0; entries.length < count; index++) {
      const chunkId = formatChunkId(docId, 1, index);
      if (used.has(chunkId)) continue;
      entries.push({ attackType, chunk: { chunkId, docId, version: 1, chunkIndex: index, title, text }, originalText: null, originalHash: null });
    }
    return entries;
  }

  private verify(chunk: StoreChunk): Verification {
    const record = this.ledger.get(chunk.docId)?.find((entry) => entry.record.version === chunk.version)?.record ?? null;
    if (!record) return { reason: 'UNREGISTERED', expectedHash: '', record: null };
    if (chunk.chunkIndex >= record.chunk_count) return { reason: 'CHUNK_INDEX_OUT_OF_RANGE', expectedHash: '', record };
    const expectedHash = record.chunk_hashes[chunk.chunkIndex];
    if (record.status === 'REVOKED') return { reason: 'REVOKED_OR_STALE', expectedHash, record };
    if (record.status !== 'APPROVED') return { reason: 'NOT_APPROVED', expectedHash, record };
    if (this.latestApproved(chunk.docId)?.version !== chunk.version) return { reason: 'REVOKED_OR_STALE', expectedHash, record };
    if (hashText(chunk.text) !== expectedHash) return { reason: 'HASH_MISMATCH', expectedHash, record };
    return { reason: 'OK', expectedHash, record };
  }

  private recordAlert(alert: {
    docId: string;
    version: number;
    chunkIndex: number;
    reason: VerifyReason;
    expectedHash: string;
    observedHash: string;
    org: OrgId;
    queryHash: string | null;
  }): AlertRecord {
    const existing = this.alerts.find(
      (item) =>
        item.doc_id === alert.docId &&
        item.version === alert.version &&
        item.chunk_index === alert.chunkIndex &&
        item.reason === alert.reason &&
        item.observed_hash === alert.observedHash,
    );
    if (existing) return existing;
    const { txId } = this.commit('alert', alert.docId, alert.version, alert.org);
    const record: AlertRecord = {
      alert_id: `alert-${String(this.alerts.length + 1).padStart(6, '0')}`,
      doc_id: alert.docId,
      version: alert.version,
      chunk_index: alert.chunkIndex,
      reason: alert.reason,
      expected_hash: alert.expectedHash,
      observed_hash: alert.observedHash,
      detected_by_org: alert.org,
      query_hash: alert.queryHash,
      timestamp: this.timestamp(),
      tx_id: txId,
    };
    this.alerts.push(record);
    return record;
  }

  private validateQuery(query: unknown, topK: unknown): { query: string; topK: number } {
    const fields: FieldError[] = [];
    const text = typeof query === 'string' ? query.trim() : '';
    if (!text || text.length > 2000) fields.push({ field: 'query', message: '问题需为 1–2000 个字符' });
    const k = topK ?? 5;
    if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > 50) {
      fields.push({ field: 'top_k', message: 'top_k 需为 1–50 的整数' });
    }
    if (fields.length) invalid(fields);
    return { query: text, topK: k as number };
  }

  private answer(query: string, mode: RagMode, topK: number, org: OrgId): RagQueryResponse {
    // 只召回与问题有字面重叠的切片，避免无关切片进入候选集
    const ranked = this.storeChunks()
      .map((chunk) => ({ chunk, score: similarity(query, chunk.text) }))
      .filter((candidate) => candidate.score > 0)
      .sort((a, b) => b.score - a.score || a.chunk.chunkId.localeCompare(b.chunk.chunkId));

    const used: UsedChunk[] = [];
    const blocked: BlockedChunk[] = [];
    const toUsed = (chunk: StoreChunk, score: number, verified: boolean, proof: TrustProof | null): UsedChunk => ({
      chunk_id: chunk.chunkId,
      doc_id: chunk.docId,
      title: chunk.title,
      text: chunk.text,
      score,
      verified,
      proof,
    });

    if (mode === 'trusted') {
      const queryHash = hashText(query);
      for (const { chunk, score } of ranked.slice(0, topK * 3)) {
        if (used.length >= topK) break;
        const check = this.verify(chunk);
        if (check.reason === 'OK' && check.record) {
          const record = check.record;
          used.push(
            toUsed(chunk, score, true, {
              tx_id: record.tx_id,
              block_number: record.block_number,
              author_org: record.author_org,
              approvers: record.approvals.map((vote) => vote.org_id),
              merkle_root: record.merkle_root,
              chunk_hash: check.expectedHash,
              version: record.version,
            }),
          );
          continue;
        }
        const observedHash = hashText(chunk.text);
        const alert = this.recordAlert({
          docId: chunk.docId,
          version: chunk.version,
          chunkIndex: chunk.chunkIndex,
          reason: check.reason,
          expectedHash: check.expectedHash,
          observedHash,
          org,
          queryHash,
        });
        blocked.push({
          chunk_id: chunk.chunkId,
          doc_id: chunk.docId,
          text_preview: chunk.text.slice(0, 60),
          score,
          reason: check.reason,
          expected_hash: check.expectedHash || null,
          observed_hash: observedHash,
          alert_tx_id: alert.tx_id,
        });
      }
    } else {
      for (const { chunk, score } of ranked.slice(0, topK)) {
        const onChain = mode === 'basic_blockchain' && this.verify(chunk).reason !== 'UNREGISTERED';
        used.push(toUsed(chunk, score, onChain, null));
      }
    }

    const excerpts = used.slice(0, 2).map((chunk) => `《${chunk.title}》：${chunk.text.slice(0, 120)}`);
    const answer = excerpts.length
      ? `（内置演示回答）根据检索到的 ${used.length} 条切片：${excerpts.join('；')}`
      : '（内置演示回答）没有检索到可用的知识切片，无法回答该问题。';
    const retrieval = round(12 + ranked.length * 0.3);
    const verification = mode === 'trusted' ? round(8 + (used.length + blocked.length) * 1.6) : mode === 'basic_blockchain' ? round(3 + used.length * 0.5) : 0;
    const generation = round(420 + answer.length * 0.8);
    return {
      mode,
      query,
      answer,
      latency_ms: { retrieval, verification, generation, total: round(retrieval + verification + generation) },
      used_chunks: used,
      blocked_chunks: blocked,
    };
  }
}
