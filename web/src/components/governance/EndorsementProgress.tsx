import { ORGANIZATIONS } from '../../config/orgs';
import type { DocumentStatus, OrgId } from '../../types/api';
import { ORG_DOT_CLASS } from '../ui/tone';

const FILLED: Readonly<Record<DocumentStatus, string>> = {
  PENDING: 'bg-warn-500',
  APPROVED: 'bg-brand-500',
  REJECTED: 'bg-alert-200',
  REVOKED: 'bg-night-300',
};

/** k-of-n 背书进度：分段进度条 + 已背书机构，如 `1/2 → 2/2 已批准`。 */
export function EndorsementProgress({
  required,
  approvalCount,
  approvers,
  status,
}: {
  required: number;
  approvalCount: number;
  /** 已加载完整记录时传入，用于展示具体是哪些机构背书。 */
  approvers?: readonly OrgId[];
  status: DocumentStatus;
}) {
  const count = approvers?.length ?? approvalCount;
  const caption = status === 'APPROVED' ? '已达门槛' : status === 'PENDING' ? '背书中' : '已终止';

  return (
    <div className="min-w-0">
      <div
        role="progressbar"
        aria-label="跨机构背书进度"
        aria-valuemin={0}
        aria-valuemax={required}
        aria-valuenow={Math.min(count, required)}
        aria-valuetext={`${count}/${required} ${caption}`}
        className="flex gap-1"
      >
        {Array.from({ length: required }, (_, index) => (
          <span key={index} className={`h-2 flex-1 rounded-full ${index < count ? FILLED[status] : 'bg-line-soft'}`} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="font-mono font-semibold text-ink">
          {count}/{required}
        </span>
        <span>{caption}</span>
        {approvers?.map((orgId) => (
          <span key={orgId} className="inline-flex items-center gap-1" title={`${ORGANIZATIONS[orgId].display_name} 已背书`}>
            <span aria-hidden="true" className={`size-1.5 rounded-full ${ORG_DOT_CLASS[orgId]}`} />
            {ORGANIZATIONS[orgId].label} ✓
          </span>
        ))}
      </div>
    </div>
  );
}
