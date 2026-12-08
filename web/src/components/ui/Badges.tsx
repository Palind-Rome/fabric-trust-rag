import { FlaskConical, Radio } from 'lucide-react';
import { ORGANIZATIONS } from '../../config/orgs';
import { STATUS_META } from '../../lib/governance';
import type { DocumentStatus, OrgId, RuntimeMode } from '../../types/api';
import { ORG_DOT_CLASS, TONE_STYLES } from './tone';

const PILL = 'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap';

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={`${PILL} ${TONE_STYLES[meta.tone].pill}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${TONE_STYLES[meta.tone].dot}`} />
      {meta.label}
    </span>
  );
}

/** 按契约 `data_source` 标注数据来源：mock 必须显示「仿真数据」。 */
export function DataSourceTag({ source }: { source: RuntimeMode | undefined }) {
  if (!source) return null;
  return source === 'mock' ? (
    <span className={`${PILL} ${TONE_STYLES.warn.pill}`} title="数据来自 mock 账本或内置演示数据，不代表真实链上结果">
      <FlaskConical aria-hidden="true" className="size-3.5" />
      仿真数据
    </span>
  ) : (
    <span className={`${PILL} ${TONE_STYLES.ok.pill}`}>
      <Radio aria-hidden="true" className="size-3.5" />
      链上实时数据
    </span>
  );
}

export function OrgChip({ orgId, detail = false }: { orgId: OrgId; detail?: boolean }) {
  const org = ORGANIZATIONS[orgId];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap" title={`${org.display_name} · ${org.msp_id}`}>
      <span aria-hidden="true" className={`size-2 rounded-full ${ORG_DOT_CLASS[orgId]}`} />
      <span className="font-semibold">{org.label}</span>
      {detail && <span className="text-muted">{org.alias}</span>}
    </span>
  );
}
