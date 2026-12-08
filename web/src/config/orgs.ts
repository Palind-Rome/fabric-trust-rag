import type { MspId, OrgId, OrgRole, OrganizationSummary } from '../types/api';

/** 联盟机构资料：契约 §1 常量 + 界面展示字段。 */
export interface OrgProfile extends OrganizationSummary {
  /** 身份切换栏短标签，如 `Org1`。 */
  label: string;
  /** 机构名称（不含括号简称）。 */
  name: string;
  /** 机构简称，如 `医院A`。 */
  alias: string;
  /** 该机构在 Fabric 网络中的 peer 节点（见 blockchain/network）。 */
  peer: string;
}

/** 排序服务节点与共识类型（blockchain/network/configtx/configtx.yaml）。 */
export const ORDERER = { host: 'orderer.trustrag.com', consensus: 'Raft (etcdraft)' } as const;
export const CHANNEL = { name: 'ragchannel', chaincode: 'trustrag' } as const;

export const ORG_IDS = ['org1', 'org2', 'org3'] as const satisfies readonly OrgId[];

export const ORGANIZATIONS: Readonly<Record<OrgId, OrgProfile>> = {
  org1: {
    org_id: 'org1',
    msp_id: 'Org1MSP',
    display_name: '协和医疗研究院（医院A）',
    roles: ['contributor'],
    label: 'Org1',
    name: '协和医疗研究院',
    alias: '医院A',
    peer: 'peer0.org1.trustrag.com',
  },
  org2: {
    org_id: 'org2',
    msp_id: 'Org2MSP',
    display_name: '同济教研联盟（高校B）',
    roles: ['contributor', 'reviewer'],
    label: 'Org2',
    name: '同济教研联盟',
    alias: '高校B',
    peer: 'peer0.org2.trustrag.com',
  },
  org3: {
    org_id: 'org3',
    msp_id: 'Org3MSP',
    display_name: '联盟监管审计中心（审计C）',
    roles: ['reviewer', 'auditor'],
    label: 'Org3',
    name: '联盟监管审计中心',
    alias: '审计C',
    peer: 'peer0.org3.trustrag.com',
  },
};

export const ROLE_LABELS: Readonly<Record<OrgRole, string>> = {
  contributor: '知识贡献',
  reviewer: '背书审核',
  auditor: '监管审计',
};

export const DEFAULT_ORG_ID: OrgId = 'org1';

export function isOrgId(value: unknown): value is OrgId {
  return typeof value === 'string' && (ORG_IDS as readonly string[]).includes(value);
}

export function hasRole(orgId: OrgId, role: OrgRole): boolean {
  return ORGANIZATIONS[orgId].roles.includes(role);
}

export function orgIdFromMsp(mspId: MspId): OrgId {
  const match = ORG_IDS.find((orgId) => ORGANIZATIONS[orgId].msp_id === mspId);
  if (!match) throw new RangeError(`未知的 MSP ID：${mspId}`);
  return match;
}

/** 契约字段视图（去掉界面专用字段），用于构造与后端一致的响应。 */
export function toOrganizationSummary(orgId: OrgId): OrganizationSummary {
  const { org_id, msp_id, display_name, roles } = ORGANIZATIONS[orgId];
  return { org_id, msp_id, display_name, roles: [...roles] };
}
