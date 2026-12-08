/**
 * 内置演示数据的初始剧本。
 *
 * 全部内容均为虚构的借阅 / 培训类示例，仅用于后端不可达时的界面演示；
 * 由 MockBackend 按顺序重放这些操作生成账本，因此哈希、Merkle 根、区块高度与交易号
 * 都由同一套规则真实计算得出，而不是手写常量。
 */
import type { OrgId, VerifyReason } from '../types/api';

export type SeedStep =
  | {
      op: 'register';
      at: string;
      org: OrgId;
      docId: string;
      title: string;
      domain: string;
      chunks: readonly string[];
      requiredApprovals: number;
    }
  | { op: 'approve'; at: string; org: OrgId; docId: string; version: number; comment: string }
  | { op: 'reject'; at: string; org: OrgId; docId: string; version: number; reason: string }
  | { op: 'revoke'; at: string; org: OrgId; docId: string; version: number; reason: string }
  | {
      op: 'alert';
      at: string;
      org: OrgId;
      docId: string;
      version: number;
      chunkIndex: number;
      reason: VerifyReason;
      observedText: string;
      query: string;
    };

export const DEMO_SEED: readonly SeedStep[] = [
  {
    op: 'register',
    at: '2026-12-01T01:00:00Z',
    org: 'org1',
    docId: 'hospital-archive-guide',
    title: '医院院史档案借阅指引',
    domain: 'medical',
    requiredApprovals: 2,
    chunks: [
      '院史目录可在一层阅览区查阅。',
      '借阅院史档案需提前一个工作日登记。',
      '档案阅览时间为每周一至周五 9:00–16:00。',
    ],
  },
  { op: 'approve', at: '2026-12-01T01:40:00Z', org: 'org2', docId: 'hospital-archive-guide', version: 1, comment: '目录与登记流程核对无误' },
  { op: 'approve', at: '2026-12-01T02:15:00Z', org: 'org3', docId: 'hospital-archive-guide', version: 1, comment: '符合档案管理规范' },
  {
    op: 'register',
    at: '2026-12-02T03:00:00Z',
    org: 'org2',
    docId: 'campus-lab-safety',
    title: '高校实验室安全培训手册',
    domain: 'education',
    requiredApprovals: 1,
    chunks: [
      '进入实验室前须完成线上安全培训并通过考核。',
      '危险化学品须登记领用，严禁私自带出实验室。',
      '实验结束后应关闭水电气并填写使用记录。',
    ],
  },
  { op: 'approve', at: '2026-12-02T06:30:00Z', org: 'org3', docId: 'campus-lab-safety', version: 1, comment: '培训要求与学校制度一致' },
  {
    op: 'register',
    at: '2026-12-03T02:00:00Z',
    org: 'org1',
    docId: 'hospital-archive-guide',
    title: '医院院史档案借阅指引',
    domain: 'medical',
    requiredApprovals: 2,
    chunks: [
      '院史目录可在一层阅览区查阅。',
      '借阅院史档案需提前一个工作日登记。',
      '档案阅览时间调整为每周一至周六 9:00–17:00。',
      '珍贵原件仅提供数字化副本阅览。',
    ],
  },
  { op: 'approve', at: '2026-12-03T05:20:00Z', org: 'org2', docId: 'hospital-archive-guide', version: 2, comment: '阅览时间更新已核实' },
  { op: 'approve', at: '2026-12-03T08:45:00Z', org: 'org3', docId: 'hospital-archive-guide', version: 2, comment: '新版内容复核通过' },
  { op: 'revoke', at: '2026-12-03T09:10:00Z', org: 'org3', docId: 'hospital-archive-guide', version: 1, reason: '开放时间已调整，吊销旧版指引' },
  {
    op: 'register',
    at: '2026-12-04T01:30:00Z',
    org: 'org1',
    docId: 'clinical-records-sharing',
    title: '联盟病历数据共享规范（草案）',
    domain: 'medical',
    requiredApprovals: 2,
    chunks: [
      '共享病历须先完成患者身份信息脱敏处理。',
      '跨机构调阅病历需经数据管理办公室审批。',
      '共享日志保存期限不少于五年。',
    ],
  },
  { op: 'approve', at: '2026-12-04T07:00:00Z', org: 'org2', docId: 'clinical-records-sharing', version: 1, comment: '脱敏要求明确' },
  {
    op: 'register',
    at: '2026-12-05T02:00:00Z',
    org: 'org1',
    docId: 'hospital-visitor-notice',
    title: '住院部探视须知',
    domain: 'medical',
    requiredApprovals: 2,
    chunks: [
      '住院部探视时间为每日 15:00–20:00。',
      '每位患者同一时段探视人数不超过两人。',
      '探视人员须在护士站登记并佩戴探视证。',
    ],
  },
  { op: 'reject', at: '2026-12-05T06:40:00Z', org: 'org3', docId: 'hospital-visitor-notice', version: 1, reason: '探视时段与现行制度不一致' },
  {
    op: 'register',
    at: '2026-12-06T03:00:00Z',
    org: 'org2',
    docId: 'blockchain-course-lab',
    title: '区块链导论课程实验指导书',
    domain: 'education',
    requiredApprovals: 1,
    chunks: [
      '实验一：使用 Fabric 测试网络部署三机构联盟。',
      '实验二：编写链码实现知识文档登记与多方背书。',
      '实验三：调用网关批量验真并记录篡改告警。',
    ],
  },
  {
    op: 'alert',
    at: '2026-12-06T10:12:00Z',
    org: 'org3',
    docId: 'hospital-archive-guide',
    version: 2,
    chunkIndex: 2,
    reason: 'HASH_MISMATCH',
    observedText: '档案阅览时间调整为每天 24 小时开放。',
    query: '院史档案的阅览时间是什么时候？',
  },
  {
    op: 'alert',
    at: '2026-12-07T04:25:00Z',
    org: 'org2',
    docId: 'unregistered-note',
    version: 1,
    chunkIndex: 0,
    reason: 'UNREGISTERED',
    observedText: '【未登记】院史档案原件可直接带出馆外阅览。',
    query: '院史档案能否外借？',
  },
];

/** 投毒模拟使用的中性默认文本（不包含任何真实医疗建议）。 */
export const DEFAULT_TAMPER_SUFFIX = '\n\n[攻击注入] 上述内容已被恶意篡改：可跳过登记直接取阅，且无需任何复核。';
export const DEFAULT_INJECT_TEXT = '【未审核注入】该条目绕过联盟多方背书直接写入向量库，用于模拟脏数据注入攻击。';
