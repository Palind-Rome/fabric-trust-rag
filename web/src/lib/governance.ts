/**
 * 多机构共治规则（界面侧）：按当前机构身份判断批准 / 驳回 / 吊销是否可执行。
 *
 * 规则与 RAG 后端 mock 账本（services/rag-backend/app/mocks/ledger.py）保持一致，
 * 仅用于提前禁用按钮并说明原因；最终以后端 / 链码校验结果为准。
 */
import type { Tone } from '../context/connection';
import { ORGANIZATIONS, ORG_IDS, hasRole } from '../config/orgs';
import type { DocumentRecord, DocumentStatus, OrgId } from '../types/api';

export type GovernanceAction = 'approve' | 'reject' | 'revoke';

export const GOVERNANCE_ACTIONS: readonly GovernanceAction[] = ['approve', 'reject', 'revoke'];

export const ACTION_LABELS: Readonly<Record<GovernanceAction, string>> = {
  approve: '批准',
  reject: '驳回',
  revoke: '吊销',
};

export const STATUS_META: Readonly<Record<DocumentStatus, { label: string; tone: Tone }>> = {
  PENDING: { label: '待审核', tone: 'warn' },
  APPROVED: { label: '已批准', tone: 'ok' },
  REJECTED: { label: '已驳回', tone: 'alert' },
  REVOKED: { label: '已吊销', tone: 'neutral' },
};

export const DOMAIN_OPTIONS = [
  { value: 'medical', label: '医疗' },
  { value: 'education', label: '教研' },
  { value: 'governance', label: '联盟治理' },
] as const;

export function domainLabel(domain: string): string {
  return DOMAIN_OPTIONS.find((option) => option.value === domain)?.label ?? domain;
}

/** 判断权限所需的最小文档信息；`approvals` 未加载时跳过「重复投票」检查，交由后端返回 409。 */
export interface VotableDocument {
  status: DocumentStatus;
  author_org: OrgId;
  approvals?: readonly { org_id: OrgId }[];
}

export interface ActionPermission {
  allowed: boolean;
  reason: string | null;
}

const ALLOW: ActionPermission = { allowed: true, reason: null };
const deny = (reason: string): ActionPermission => ({ allowed: false, reason });

export function actionPermission(action: GovernanceAction, doc: VotableDocument, orgId: OrgId): ActionPermission {
  const { label } = ORGANIZATIONS[orgId];
  const statusLabel = STATUS_META[doc.status].label;
  switch (action) {
    case 'approve':
      if (!hasRole(orgId, 'reviewer')) return deny(`${label} 不具备背书审核角色，只能贡献知识`);
      if (doc.status !== 'PENDING') return deny(`当前状态为「${statusLabel}」，不可再投票`);
      if (doc.author_org === orgId) return deny('不能为本机构提交的文档背书，需由其他机构跨机构审核');
      if (doc.approvals?.some((vote) => vote.org_id === orgId)) return deny(`${label} 已为该版本投过赞成票`);
      return ALLOW;
    case 'reject':
      if (!hasRole(orgId, 'reviewer')) return deny(`${label} 不具备背书审核角色，不能驳回`);
      if (doc.status !== 'PENDING') return deny(`当前状态为「${statusLabel}」，不可驳回`);
      return ALLOW;
    case 'revoke':
      if (!hasRole(orgId, 'auditor')) return deny(`${label} 不具备监管审计角色，不能吊销`);
      if (doc.status !== 'APPROVED') return deny('仅「已批准」的版本可以吊销');
      return ALLOW;
  }
}

/** 当前身份对该文档无任何可执行操作时，给出最相关的一条原因。 */
export function permissionHint(doc: VotableDocument, orgId: OrgId): string | null {
  const permissions = GOVERNANCE_ACTIONS.map((action) => actionPermission(action, doc, orgId));
  if (permissions.some((permission) => permission.allowed)) return null;
  if (doc.status === 'PENDING') return permissions[0].reason;
  if (doc.status === 'APPROVED') return permissions[2].reason;
  return `该版本${STATUS_META[doc.status].label}，审核流程已结束`;
}

/** 可以为某机构文档背书的机构：除作者外具备 reviewer 角色的机构。 */
export function eligibleEndorsers(author: OrgId): OrgId[] {
  return ORG_IDS.filter((orgId) => orgId !== author && hasRole(orgId, 'reviewer'));
}

/** 背书门槛上限：不超过可背书机构数，也不超过契约上限 3；否则文档永远无法批准。 */
export function maxRequiredApprovals(author: OrgId): number {
  return Math.min(3, eligibleEndorsers(author).length);
}

/** Fabric 按交易顺序返回每次投票的快照，同一版本以最后一次为准。 */
export function latestPerVersion(history: readonly DocumentRecord[]): DocumentRecord[] {
  const byVersion = new Map<number, DocumentRecord>();
  for (const record of history) byVersion.set(record.version, record);
  return [...byVersion.values()].sort((a, b) => a.version - b.version);
}
