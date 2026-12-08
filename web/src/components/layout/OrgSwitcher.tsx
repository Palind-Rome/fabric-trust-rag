import { ORGANIZATIONS, ORG_IDS } from '../../config/orgs';
import { useSession } from '../../context/session';
import { ORG_DOT_CLASS } from '../ui/tone';

/** 顶部联盟机构身份切换：切换后所有请求的 `X-Org-Id` 随之改变。 */
export function OrgSwitcher() {
  const { orgId, setOrgId } = useSession();

  return (
    <div
      role="group"
      aria-label="切换操作机构身份"
      className="inline-flex items-center gap-1 rounded-xl border border-line bg-canvas p-1"
    >
      {ORG_IDS.map((id) => {
        const org = ORGANIZATIONS[id];
        const active = id === orgId;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            title={`${org.display_name} · ${org.msp_id}`}
            onClick={() => setOrgId(id)}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold transition-colors ${
              active ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-muted hover:bg-surface/70 hover:text-ink'
            }`}
          >
            <span aria-hidden="true" className={`size-2 rounded-full ${ORG_DOT_CLASS[id]}`} />
            {org.label}
            <span className="hidden font-normal text-muted xl:inline">· {org.alias}</span>
          </button>
        );
      })}
    </div>
  );
}
