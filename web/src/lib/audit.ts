/**
 * 审计与溯源的展示规则：告警原因说明、告警交易定位、哈希逐字符比对、版本间切片变化。
 */
import type { Tone } from '../context/connection';
import type { AlertRecord, DocumentRecord, VerifyReason } from '../types/api';

/** 审计页定位告警所用的查询参数名：`/audit?tx=<告警交易 ID>`。 */
export const AUDIT_TX_PARAM = 'tx';

/**
 * 指向某条告警的审计页链接。问答结果里被拦截的切片可用 `blocked_chunks[].alert_tx_id`
 * 跳转到这里，审计页会滚动并高亮 `tx_id` 相同的告警。
 */
export function auditAlertHref(alertTxId: string): string {
  return `/audit?${new URLSearchParams({ [AUDIT_TX_PARAM]: alertTxId.trim() })}`;
}

/** 按告警交易 ID 查找告警（契约：`AlertRecord.tx_id` 与 `BlockedChunk.alert_tx_id` 为同一交易）。 */
export function findAlertByTx(alerts: readonly AlertRecord[], txId: string): AlertRecord | undefined {
  const target = txId.trim().toLowerCase();
  if (!target) return undefined;
  return alerts.find((alert) => alert.tx_id.toLowerCase() === target);
}

export interface ReasonMeta {
  /** 验真失败原因。 */
  label: string;
  /** 对应的攻击类型（契约 §3.3 的四类攻击）。 */
  attack: string;
  description: string;
  tone: Tone;
}

export const REASON_META: Readonly<Record<VerifyReason, ReasonMeta>> = {
  HASH_MISMATCH: {
    label: '哈希不匹配',
    attack: '文本篡改',
    description: '检索到的切片与链上登记的 SHA-256 不一致，向量库中的文本被改动过。',
    tone: 'alert',
  },
  UNREGISTERED: {
    label: '链上未登记',
    attack: '未登记注入 / 定向投毒',
    description: '链上没有这条切片的登记记录，来源不明，不能进入回答。',
    tone: 'alert',
  },
  NOT_APPROVED: {
    label: '未通过审核',
    attack: '未审核注入',
    description: '切片所属文档尚未达到跨机构背书门槛，不能进入回答。',
    tone: 'warn',
  },
  REVOKED_OR_STALE: {
    label: '已吊销或过期',
    attack: '过期版本回滚',
    description: '切片来自已吊销或已被新版本替代的文档版本。',
    tone: 'warn',
  },
  CHUNK_INDEX_OUT_OF_RANGE: {
    label: '切片序号越界',
    attack: '伪造切片序号',
    description: '切片序号超出链上登记的切片数量。',
    tone: 'alert',
  },
  OK: { label: '验证通过', attack: '—', description: '与链上记录一致。', tone: 'ok' },
};

export interface DiffSegment {
  text: string;
  changed: boolean;
}

/**
 * 以 reference 为基准逐字符比对 value，合并连续的相同 / 不同片段，用于高亮两个哈希的差异位置。
 * reference 为空（如未登记切片没有链上哈希）时整串视为差异。
 */
export function hashDiff(value: string, reference: string): DiffSegment[] {
  if (!value) return [];
  const segments: DiffSegment[] = [];
  for (let i = 0; i < value.length; i++) {
    const changed = !reference || value[i] !== reference[i];
    const last = segments[segments.length - 1];
    if (last && last.changed === changed) last.text += value[i];
    else segments.push({ text: value[i], changed });
  }
  return segments;
}

/** 两个哈希中位置相同但字符不同的数量。 */
export function differingChars(a: string, b: string): number {
  if (!a || !b) return Math.max(a.length, b.length);
  let count = Math.abs(a.length - b.length);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) count++;
  return count;
}

export type ChunkChange = 'initial' | 'unchanged' | 'modified' | 'added';

export const CHUNK_CHANGE_LABELS: Readonly<Record<ChunkChange, string>> = {
  initial: '首次登记',
  unchanged: '未变',
  modified: '已修改',
  added: '新增',
};

/** 当前版本每个切片相对上一版本的变化，以及上一版本中被删去的切片数。 */
export function compareVersions(
  previous: DocumentRecord | undefined,
  current: DocumentRecord,
): { changes: ChunkChange[]; removed: number } {
  if (!previous) return { changes: current.chunk_hashes.map(() => 'initial'), removed: 0 };
  const changes = current.chunk_hashes.map((hash, index): ChunkChange => {
    if (index >= previous.chunk_hashes.length) return 'added';
    return previous.chunk_hashes[index] === hash ? 'unchanged' : 'modified';
  });
  return { changes, removed: Math.max(0, previous.chunk_hashes.length - current.chunk_hashes.length) };
}
