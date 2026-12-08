/**
 * 统一接口契约的 TypeScript 映射。
 *
 * 字段名、枚举值与 docs/api-contract.md 保持一致；可空性以 RAG 后端的
 * pydantic 模型（services/rag-backend/app/api/schemas.py）为准。
 * 时间字段统一为 ISO 8601 字符串。修改跨服务字段时请先更新契约文档。
 */

/** ISO 8601 时间字符串，例如 `2026-12-10T10:00:00Z`。 */
export type IsoDateTime = string;

// --------------------------------------------------------------------------
// §1 联盟机构常量
// --------------------------------------------------------------------------

export type OrgId = 'org1' | 'org2' | 'org3';
export type MspId = 'Org1MSP' | 'Org2MSP' | 'Org3MSP';
export type OrgRole = 'contributor' | 'reviewer' | 'auditor';

/** 运行模式：`live` 连接真实依赖，`mock` 为离线仿真。 */
export type RuntimeMode = 'live' | 'mock';

// --------------------------------------------------------------------------
// 共享枚举
// --------------------------------------------------------------------------

export type DocumentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED';

/** 检索期验真结果原因（§2.5 / §3.4）。 */
export type VerifyReason =
  | 'OK'
  | 'HASH_MISMATCH'
  | 'UNREGISTERED'
  | 'NOT_APPROVED'
  | 'REVOKED_OR_STALE'
  | 'CHUNK_INDEX_OUT_OF_RANGE';

export type RagMode = 'traditional' | 'basic_blockchain' | 'trusted';

export type AttackType = 'tamper_text' | 'unapproved_inject' | 'stale_version' | 'targeted_poison';

export type DocumentFormat = 'text' | 'markdown' | 'json';

// --------------------------------------------------------------------------
// §3.6 统一错误响应
// --------------------------------------------------------------------------

/** 契约列出的错误码；后端还可能返回 `FORBIDDEN`（角色不足）与 `DATA_INTEGRITY_ERROR`。 */
export type ApiErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'DATA_INTEGRITY_ERROR';

export interface FieldError {
  field: string;
  message: string;
}

export interface ErrorDetail {
  code: ApiErrorCode | (string & {});
  message: string;
  component?: string | null;
  required_issue?: string | null;
  fields?: FieldError[] | null;
  detail?: Record<string, unknown> | null;
}

export interface ErrorResponse {
  error: ErrorDetail;
}

// --------------------------------------------------------------------------
// §3.1 系统与联盟总览
// --------------------------------------------------------------------------

export type HealthState = 'ok' | 'degraded';
export type ComponentState = 'ok' | 'mock' | 'unavailable' | 'disabled' | 'degraded';

export interface ComponentHealth {
  status: ComponentState;
  detail?: string | null;
}

/** `GET /api/v1/health` */
export interface HealthResponse {
  status: HealthState;
  service: string;
  version: string;
  mode: RuntimeMode;
  /** 已知键：`qdrant`、`fabric_gateway`、`ipfs`。 */
  components: Record<string, ComponentHealth>;
  timestamp: IsoDateTime;
}

export interface OrganizationSummary {
  org_id: OrgId;
  msp_id: MspId;
  display_name: string;
  roles: OrgRole[];
}

export interface DocumentCounts {
  total: number;
  approved: number;
  pending: number;
  rejected: number;
  revoked: number;
}

/** `GET /api/v1/overview` */
export interface OverviewResponse {
  block_height: number;
  active_orgs: number;
  organizations: OrganizationSummary[];
  documents: DocumentCounts;
  chunk_total: number;
  tampered_chunks: number;
  alerts_total: number;
  /** 统计来源，前端据此展示「仿真数据」标记。 */
  data_source: RuntimeMode;
  degraded: boolean;
  updated_at: IsoDateTime;
}

// --------------------------------------------------------------------------
// §3.2 多机构知识入库与审核
// --------------------------------------------------------------------------

/** `POST /api/v1/documents` 请求体 */
export interface DocumentCreateRequest {
  title: string;
  domain: string;
  content: string;
  org_id: OrgId;
  doc_id?: string | null;
  format?: DocumentFormat;
  /** k-of-n 背书门槛，1–3，默认 2。 */
  required_approvals?: number;
}

/** `POST /api/v1/documents` 响应（201） */
export interface DocumentCreateResponse {
  doc_id: string;
  version: number;
  status: DocumentStatus;
  merkle_root: string;
  chunk_count: number;
  chunk_hashes: string[];
  ipfs_cid: string | null;
  tx_id: string;
  block_number: number;
  created_at: IsoDateTime;
}

/** 一次背书 / 驳回 / 吊销投票。 */
export interface VoteRecord {
  org_id: OrgId;
  msp_id: MspId;
  comment: string | null;
  reason: string | null;
  timestamp: IsoDateTime;
}

/** 链上完整知识记录（KnowledgeRecord）。 */
export interface DocumentRecord {
  doc_id: string;
  version: number;
  title: string;
  domain: string;
  author_org: OrgId;
  author_msp_id: MspId;
  author_signature: string;
  merkle_root: string;
  chunk_hashes: string[];
  chunk_count: number;
  ipfs_cid: string | null;
  status: DocumentStatus;
  required_approvals: number;
  approvals: VoteRecord[];
  rejections: VoteRecord[];
  tx_id: string;
  block_number: number;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

/** 列表接口使用的精简记录。 */
export interface DocumentSummary {
  doc_id: string;
  version: number;
  title: string;
  domain: string;
  author_org: OrgId;
  status: DocumentStatus;
  chunk_count: number;
  required_approvals: number;
  approval_count: number;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

export interface DocumentListParams {
  status?: DocumentStatus;
  domain?: string;
  limit?: number;
  offset?: number;
}

/** `GET /api/v1/documents` */
export interface DocumentListResponse {
  items: DocumentSummary[];
  total: number;
  data_source: RuntimeMode;
}

/** `GET /api/v1/documents/{doc_id}/history` */
export interface DocumentHistoryResponse {
  doc_id: string;
  versions: DocumentRecord[];
}

/** approve / reject / revoke 共用请求体；`org_id` 缺省时取 `X-Org-Id` 请求头。 */
export interface DocumentActionRequest {
  version: number;
  org_id?: OrgId | null;
  comment?: string | null;
  reason?: string | null;
}

export interface DocumentActionResponse {
  document: DocumentRecord;
  tx_id: string;
  block_number: number;
}

// --------------------------------------------------------------------------
// §3.3 一键投毒攻击模拟
// --------------------------------------------------------------------------

/** `POST /api/v1/attacks/simulate` 请求体 */
export interface AttackSimulateRequest {
  attack_type: AttackType;
  /** 取值 (0, 1]。 */
  poison_ratio: number;
  target_doc_id?: string | null;
  target_query?: string | null;
  /** `targeted_poison` 必填。 */
  malicious_claim?: string | null;
}

/** 被污染切片的前后对比；插入型攻击没有链上原文，`original_*` 为 null。 */
export interface ChunkDiff {
  chunk_id: string;
  doc_id: string;
  version: number;
  chunk_index: number;
  original_text: string | null;
  poisoned_text: string;
  original_hash: string | null;
  poisoned_hash: string;
}

export interface AttackSimulateResponse {
  attack_type: AttackType;
  poison_ratio: number;
  poisoned_chunk_count: number;
  total_chunk_count: number;
  diffs: ChunkDiff[];
  data_source: RuntimeMode;
  applied_at: IsoDateTime;
}

export interface PoisonedChunkSummary {
  chunk_id: string;
  doc_id: string;
  version: number;
  chunk_index: number;
  attack_type: AttackType;
  original_hash: string | null;
  poisoned_hash: string;
}

/** `GET /api/v1/attacks/status` */
export interface AttackStatusResponse {
  poisoned_chunk_count: number;
  total_chunk_count: number;
  poison_ratio: number;
  poisoned_chunks: PoisonedChunkSummary[];
  attack_types: AttackType[];
  data_source: RuntimeMode;
}

/** `POST /api/v1/attacks/reset` */
export interface AttackResetResponse {
  restored_chunk_count: number;
  remaining_poisoned_count: number;
  restored_at: IsoDateTime;
}

// --------------------------------------------------------------------------
// §3.4 三模式 RAG 问答
// --------------------------------------------------------------------------

export interface RagQueryRequest {
  query: string;
  mode?: RagMode;
  /** 1–50，默认 5。 */
  top_k?: number;
}

export interface RagCompareRequest {
  query: string;
  /** 至少 1 项，缺省为全部三种模式。 */
  modes?: RagMode[];
  top_k?: number;
}

/** 合法切片附带的链上可信凭证。 */
export interface TrustProof {
  tx_id: string;
  block_number: number;
  author_org: OrgId;
  approvers: OrgId[];
  merkle_root: string;
  chunk_hash: string;
  version: number;
}

export interface UsedChunk {
  chunk_id: string;
  doc_id: string;
  title: string;
  text: string;
  score: number;
  /** traditional 恒为 false；trusted 恒为 true 且必带 proof。 */
  verified: boolean;
  proof: TrustProof | null;
}

export interface BlockedChunk {
  chunk_id: string;
  doc_id: string;
  text_preview: string;
  score: number;
  reason: VerifyReason;
  expected_hash: string | null;
  observed_hash: string | null;
  alert_tx_id: string | null;
}

/** 端到端耗时拆分，单位毫秒。 */
export interface LatencyBreakdown {
  retrieval: number;
  verification: number;
  generation: number;
  total: number;
}

/** `POST /api/v1/rag/query` */
export interface RagQueryResponse {
  mode: RagMode;
  query: string;
  answer: string;
  latency_ms: LatencyBreakdown;
  used_chunks: UsedChunk[];
  blocked_chunks: BlockedChunk[];
}

/** `POST /api/v1/rag/compare` */
export interface RagCompareResponse {
  query: string;
  results: RagQueryResponse[];
}

// --------------------------------------------------------------------------
// §3.5 审计告警与实验指标
// --------------------------------------------------------------------------

export interface AlertRecord {
  alert_id: string;
  doc_id: string;
  version: number;
  chunk_index: number;
  reason: VerifyReason;
  expected_hash: string;
  observed_hash: string;
  detected_by_org: OrgId;
  query_hash: string | null;
  timestamp: IsoDateTime;
  tx_id: string;
}

/** `GET /api/v1/alerts`（按时间倒序） */
export interface AlertListResponse {
  items: AlertRecord[];
  total: number;
  data_source: RuntimeMode;
}

/** `GET /api/v1/metrics/experiments`；结果文件尚未生成时 `available` 为 false。 */
export interface ExperimentMetricsResponse {
  available: boolean;
  source_path: string | null;
  generated_at: IsoDateTime | null;
  metrics: Record<string, unknown>;
}

// --------------------------------------------------------------------------
// §2 Fabric Gateway（由 RAG 后端调用，前端不直接访问；类型供展示链上凭证复用）
// --------------------------------------------------------------------------

/** `GET /api/fabric/health` */
export interface FabricHealthResponse {
  status: string;
  mode: RuntimeMode;
  channel: string;
  chaincode: string;
  block_height: number;
  orgs: MspId[];
}

/** `POST /api/fabric/documents` 请求体 */
export interface FabricRegisterDocumentRequest {
  doc_id: string;
  version: number;
  title: string;
  domain: string;
  author_org: MspId;
  author_signature: string;
  merkle_root: string;
  chunk_hashes: string[];
  ipfs_cid?: string | null;
  required_approvals: number;
}

export interface FabricRegisterDocumentResponse {
  doc_id: string;
  version: number;
  status: DocumentStatus;
  tx_id: string;
  block_number: number;
  created_at: IsoDateTime;
}

export interface FabricApproveRequest {
  version: number;
  reviewer_org: MspId;
  comment?: string;
}

export interface FabricRejectRequest {
  version: number;
  reviewer_org: MspId;
  reason?: string;
}

export interface FabricRevokeRequest {
  version: number;
  auditor_org: MspId;
  reason?: string;
}

export interface FabricVerifyItem {
  chunk_id: string;
  doc_id: string;
  version: number;
  chunk_index: number;
  observed_hash: string;
}

/** `POST /api/fabric/verify/batch` 请求体 */
export interface FabricVerifyBatchRequest {
  mode: RagMode;
  items: FabricVerifyItem[];
}

export interface FabricVerifyProof {
  tx_id: string;
  block_number: number;
  author_org: MspId;
  approvers: MspId[];
  merkle_root: string;
  version: number;
}

export interface FabricVerifyResult {
  chunk_id: string;
  valid: boolean;
  reason: VerifyReason;
  expected_hash: string;
  doc_status: DocumentStatus;
  is_latest_version: boolean;
  proof: FabricVerifyProof | null;
}

export interface FabricVerifyBatchResponse {
  verify_latency_ms: number;
  cache_hit: boolean;
  results: FabricVerifyResult[];
}

/** `POST /api/fabric/alerts` 请求体 */
export interface FabricAlertRequest {
  doc_id: string;
  version: number;
  chunk_index: number;
  reason: VerifyReason;
  expected_hash: string;
  observed_hash: string;
  detected_by_org: MspId;
  query_hash: string;
}
