import { ArrowUpRight, Construction, type LucideIcon } from 'lucide-react';
import { useSession } from '../context/session';

const REPO_URL = 'https://github.com/Palind-Rome/fabric-trust-rag';

export interface PlannedIssue {
  number: number;
  owner: string;
  title: string;
}

export interface WireframeBlock {
  label: string;
  /** 在 6 列网格中占的列数（桌面端）。 */
  span: 2 | 3 | 4 | 6;
  tall?: boolean;
}

export interface PagePlaceholderProps {
  title: string;
  description: string;
  icon: LucideIcon;
  issues: readonly PlannedIssue[];
  wireframe: readonly WireframeBlock[];
  endpoints: readonly string[];
}

const SPAN_CLASS = {
  2: 'sm:col-span-3 lg:col-span-2',
  3: 'sm:col-span-3',
  4: 'sm:col-span-6 lg:col-span-4',
  6: 'sm:col-span-6',
} as const;

/** 页面占位框架：说明负责 Issue、规划布局与对接接口，后续 Issue 在此基础上实现。 */
export function PagePlaceholder({ title, description, icon: Icon, issues, wireframe, endpoints }: PagePlaceholderProps) {
  const { org } = useSession();

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-night-800 text-brand-300">
          <Icon aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
          <p className="mt-1.5 max-w-3xl text-muted">{description}</p>
        </div>
      </header>

      <section
        aria-label="开发进度"
        className="mt-6 flex flex-wrap items-start gap-3 rounded-2xl border border-warn-200 bg-warn-50 px-4 py-3.5 text-warn-700"
      >
        <Construction aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">页面框架已就绪，具体功能开发中</p>
          <p className="mt-0.5">
            负责 Issue：
            {issues.map((issue, index) => (
              <span key={issue.number}>
                {index > 0 && '；'}
                <a
                  href={`${REPO_URL}/issues/${issue.number}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 font-semibold underline underline-offset-2"
                >
                  #{issue.number}
                  <ArrowUpRight aria-hidden="true" className="size-3.5" />
                </a>{' '}
                {issue.title}（{issue.owner}）
              </span>
            ))}
          </p>
        </div>
      </section>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby="wireframe-title">
          <h2 id="wireframe-title" className="text-sm font-semibold text-muted">
            规划布局
          </h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-6">
            {wireframe.map((block) => (
              <li
                key={block.label}
                className={`flex items-center justify-center rounded-2xl border-2 border-dashed border-line bg-surface/60 px-4 text-center text-sm font-medium text-muted ${
                  block.tall ? 'min-h-44' : 'min-h-24'
                } ${SPAN_CLASS[block.span]}`}
              >
                {block.label}
              </li>
            ))}
          </ul>
        </section>

        <aside className="space-y-4">
          <section aria-labelledby="endpoints-title" className="rounded-2xl border border-line bg-surface p-4">
            <h2 id="endpoints-title" className="text-sm font-semibold">
              对接接口
            </h2>
            <ul className="mt-3 space-y-2">
              {endpoints.map((endpoint) => (
                <li key={endpoint} className="rounded-lg bg-canvas px-2.5 py-1.5 font-mono text-xs break-all text-ink">
                  {endpoint}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted">字段定义见 docs/api-contract.md 与 web/src/types/api.ts。</p>
          </section>

          <section aria-labelledby="identity-title" className="rounded-2xl border border-line bg-surface p-4">
            <h2 id="identity-title" className="text-sm font-semibold">
              请求身份
            </h2>
            <p className="mt-2 text-sm text-muted">
              当前以 <span className="font-semibold text-ink">{org.display_name}</span> 身份访问，所有请求自动携带{' '}
              <code className="rounded bg-canvas px-1 font-mono text-xs text-ink">X-Org-Id: {org.org_id}</code>。
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
