import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { ConnectionBadge, DataSourceBanner, DataSourceSelect } from '../components/layout/ConnectionStatus';
import { OrgSwitcher } from '../components/layout/OrgSwitcher';
import { Sidebar } from '../components/layout/Sidebar';
import { findNavItem } from '../navigation';

/** 统一布局：侧边导航 + 顶部机构身份切换栏 / 数据源 / 连接状态 + 页面内容。 */
export function AppLayout() {
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  const current = findNavItem(pathname);

  useEffect(() => {
    document.title = current ? `${current.label} · Fabric-Trust-RAG` : 'Fabric-Trust-RAG 联盟演示';
  }, [current]);

  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navOpen]);

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:shadow-lg"
      >
        跳到主要内容
      </a>

      <aside className="hidden lg:sticky lg:top-0 lg:block lg:h-dvh">
        <Sidebar />
      </aside>

      {navOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div aria-hidden="true" className="absolute inset-0 bg-night-950/60" onClick={() => setNavOpen(false)} />
          <div role="dialog" aria-modal="true" aria-label="导航菜单" className="absolute inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl">
            <Sidebar onNavigate={() => setNavOpen(false)} />
            <button
              type="button"
              onClick={() => setNavOpen(false)}
              aria-label="关闭导航菜单"
              className="absolute top-4 right-3 grid size-9 cursor-pointer place-items-center rounded-lg text-night-200 hover:bg-white/10"
            >
              <X aria-hidden="true" className="size-5" />
            </button>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur">
          <div className="flex items-center gap-3 px-4 py-3 lg:px-8">
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              aria-label="打开导航菜单"
              aria-expanded={navOpen}
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-line lg:hidden"
            >
              <Menu aria-hidden="true" className="size-5" />
            </button>
            {/* 中等宽度下右侧控件较宽，标题让位（页面自身有 h1，侧边导航也有高亮） */}
            <div className="min-w-0 flex-1 md:max-xl:invisible">
              <p className="truncate text-xs text-muted">Hyperledger Fabric 2.5 · 三机构联盟</p>
              <p className="truncate text-base font-bold">{current?.label ?? '页面不存在'}</p>
            </div>
            <div className="hidden items-center gap-3 md:flex">
              <DataSourceSelect />
              <ConnectionBadge />
              <OrgSwitcher />
            </div>
            <div className="md:hidden">
              <ConnectionBadge />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2 md:hidden">
            <OrgSwitcher />
            <DataSourceSelect />
          </div>
          <DataSourceBanner />
        </header>

        <main id="main" tabIndex={-1} className="min-w-0 flex-1 focus:outline-none">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
