import { Link2 } from 'lucide-react';
import { NavLink } from 'react-router';
import { ROLE_LABELS } from '../../config/orgs';
import { useSession } from '../../context/session';
import { NAV_ITEMS } from '../../navigation';
import { ORG_DOT_CLASS } from '../ui/tone';

export function LogoMark({ className = 'size-10' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className}>
      <rect width="32" height="32" rx="8" fill="#153c34" />
      <path d="M16 5.5 25 10.5v11L16 26.5 7 21.5v-11z" fill="none" stroke="#7fd1a8" strokeWidth="2" strokeLinejoin="round" />
      <path d="m11.5 16 3 3 6-6.5" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 深色侧边导航 + 当前操作身份卡片。 */
export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { org, orgId } = useSession();

  return (
    <div className="flex h-full flex-col bg-night-900 text-night-200">
      <div className="flex items-center gap-3 px-5 pt-6 pb-5">
        <LogoMark />
        <div className="min-w-0">
          <p className="text-[15px] leading-tight font-bold tracking-tight text-white">Fabric-Trust-RAG</p>
          <p className="mt-0.5 text-xs text-night-300">多机构可信 RAG 联盟演示</p>
        </div>
      </div>

      <nav aria-label="主导航" className="flex-1 overflow-y-auto px-3 pb-3">
        <p className="px-3 pb-2 text-[11px] font-semibold tracking-[0.14em] text-night-300">演示导航</p>
        <ul className="space-y-1">
          {NAV_ITEMS.map((item, index) => {
            const Icon = item.icon;
            return (
              <li key={item.path}>
                <NavLink
                  to={item.path}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    `relative flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ${
                      isActive ? 'bg-white/10 text-white' : 'hover:bg-white/5 hover:text-white'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <span aria-hidden="true" className="absolute inset-y-2.5 left-0 w-1 rounded-full bg-brand-300" />}
                      <span
                        className={`grid size-9 shrink-0 place-items-center rounded-lg ${
                          isActive ? 'bg-brand-600 text-white' : 'bg-white/5 text-night-200'
                        }`}
                      >
                        <Icon aria-hidden="true" className="size-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold">{item.label}</span>
                        <span className="block truncate text-xs text-night-300">{item.caption}</span>
                      </span>
                      <span aria-hidden="true" className="font-mono text-[11px] text-night-300/70">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                    </>
                  )}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>

      <section aria-label="当前操作身份" className="m-3 rounded-2xl border border-white/10 bg-night-800/70 p-4">
        <p className="text-[11px] font-semibold tracking-[0.14em] text-night-300">当前操作身份</p>
        <p className="mt-2 flex items-center gap-2">
          <span aria-hidden="true" className={`size-2.5 rounded-full ${ORG_DOT_CLASS[orgId]}`} />
          <span className="font-mono text-sm font-semibold text-white">{org.msp_id}</span>
        </p>
        <p className="mt-1 text-sm">{org.display_name}</p>
        <ul aria-label="角色" className="mt-3 flex flex-wrap gap-1.5">
          {org.roles.map((role) => (
            <li key={role} className="rounded-md bg-white/10 px-2 py-0.5 text-xs text-white">
              {ROLE_LABELS[role]}
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-night-300">
          <Link2 aria-hidden="true" className="size-3.5" />
          通道 ragchannel · 链码 trustrag
        </p>
      </section>
    </div>
  );
}
