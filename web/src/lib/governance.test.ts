import { describe, expect, it } from 'vitest';
import { ORG_IDS } from '../config/orgs';
import { ApiError } from '../services/errors';
import { MockBackend } from '../services/mockBackend';
import type { DocumentRecord, OrgId } from '../types/api';
import {
  GOVERNANCE_ACTIONS,
  latestPerVersion,
  actionPermission,
  eligibleEndorsers,
  maxRequiredApprovals,
  permissionHint,
  type GovernanceAction,
} from './governance';

const fresh = () => new MockBackend({ now: () => new Date('2026-12-08T00:00:00Z') });

function latestRecords(backend: MockBackend): DocumentRecord[] {
  return backend
    .listDocuments()
    .items.map((summary) => backend.documentHistory(summary.doc_id).versions.find((v) => v.version === summary.version)!);
}

function perform(backend: MockBackend, action: GovernanceAction, record: DocumentRecord, orgId: OrgId) {
  const body = { version: record.version };
  if (action === 'approve') return backend.approveDocument(record.doc_id, body, orgId);
  if (action === 'reject') return backend.rejectDocument(record.doc_id, body, orgId);
  return backend.revokeDocument(record.doc_id, body, orgId);
}

describe('按机构身份判断审核权限', () => {
  const pendingByOrg1 = { status: 'PENDING', author_org: 'org1', approvals: [{ org_id: 'org2' }] } as const;

  it('Org1 只能贡献，Org2 / Org3 可跨机构背书', () => {
    expect(actionPermission('approve', pendingByOrg1, 'org1')).toMatchObject({ allowed: false });
    expect(actionPermission('approve', pendingByOrg1, 'org3')).toEqual({ allowed: true, reason: null });
    expect(actionPermission('approve', pendingByOrg1, 'org2').reason).toMatch(/已为该版本投过赞成票/);
  });

  it('禁止为本机构文档背书，仅审计机构可吊销已批准版本', () => {
    expect(actionPermission('approve', { status: 'PENDING', author_org: 'org2' }, 'org2').reason).toMatch(/本机构/);
    expect(actionPermission('revoke', { status: 'APPROVED', author_org: 'org1' }, 'org2').allowed).toBe(false);
    expect(actionPermission('revoke', { status: 'APPROVED', author_org: 'org1' }, 'org3').allowed).toBe(true);
    expect(actionPermission('revoke', { status: 'PENDING', author_org: 'org1' }, 'org3').allowed).toBe(false);
  });

  it('无可执行操作时给出最相关的原因', () => {
    expect(permissionHint(pendingByOrg1, 'org1')).toMatch(/不具备背书审核角色/);
    expect(permissionHint({ status: 'REJECTED', author_org: 'org1' }, 'org3')).toMatch(/审核流程已结束/);
    expect(permissionHint(pendingByOrg1, 'org3')).toBeNull();
  });

  it('背书门槛不超过可背书机构数', () => {
    expect(eligibleEndorsers('org1')).toEqual(['org2', 'org3']);
    expect(eligibleEndorsers('org2')).toEqual(['org3']);
    expect(maxRequiredApprovals('org1')).toBe(2);
    expect(maxRequiredApprovals('org2')).toBe(1);
  });

  it('界面权限判断与账本规则逐一一致（覆盖全部文档 × 机构 × 操作）', () => {
    for (const record of latestRecords(fresh())) {
      for (const orgId of ORG_IDS) {
        for (const action of GOVERNANCE_ACTIONS) {
          const expected = actionPermission(action, record, orgId).allowed;
          let succeeded = true;
          try {
            perform(fresh(), action, record, orgId);
          } catch (error) {
            expect(error).toBeInstanceOf(ApiError);
            succeeded = false;
          }
          expect({ doc: record.doc_id, orgId, action, allowed: succeeded }).toEqual({
            doc: record.doc_id,
            orgId,
            action,
            allowed: expected,
          });
        }
      }
    }
  });
});

it('同一版本从登记到两票通过后只使用最后的快照', () => {
  const approved = latestRecords(fresh()).find((r) => r.status === 'APPROVED' && r.approvals.length === 2)!;
  const pending = { ...approved, status: 'PENDING' as const, approvals: [] };
  const first = { ...pending, approvals: approved.approvals.slice(0, 1) };
  expect(latestPerVersion([pending, first])).toEqual([first]);
  expect(latestPerVersion([pending, first, approved])).toEqual([approved]);
});
