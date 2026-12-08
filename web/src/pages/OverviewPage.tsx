import {
  ArrowRight,
  Blocks,
  FileText,
  Layers,
  LayoutDashboard,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { EndorsementProgress } from '../components/governance/EndorsementProgress';
import { DataSourceTag, OrgChip, StatusBadge } from '../components/ui/Badges';
import { COMPONENT_LABELS, COMPONENT_STATES } from '../components/ui/componentStates';
import { ErrorPanel, LoadingBlock } from '../components/ui/Feedback';
import { ORG_DOT_CLASS } from '../components/ui/tone';
import { CHANNEL, ORDERER, ORGANIZATIONS, ORG_IDS, ROLE_LABELS, hasRole } from '../config/orgs';
import { useSession } from '../context/session';
import { useApiQuery } from '../hooks/useApiQuery';
import { formatCount, formatDateTime, formatTime, percent } from '../lib/format';
import { STATUS_META } from '../lib/governance';
import type { DocumentCounts, DocumentListResponse, DocumentStatus, HealthResponse, OrgId, OverviewResponse } from '../types/api';

const REFRESH_MS = 10_000;

const DISTRIBUTION: readonly { status: DocumentStatus; key: Exclude<keyof DocumentCounts, 'total'>; bar: string }[] = [
  { status: 'APPROVED', key: 'approved', bar: 'bg-brand-500' },
  { status: 'PENDING', key: 'pending', bar: 'bg-warn-500' },
  { status: 'REJECTED', key: 'rejected', bar: 'bg-alert-500' },
  { status: 'REVOKED', key: 'revoked', bar: 'bg-night-300' },
];

interface KpiProps {
  icon: LucideIcon;
  label: string;
  value: string;
  caption: string;
  tone?: 'brand' | 'alert';
  to?: string;
}

function Kpi({ icon: Icon, label, value, caption, tone = 'brand', to }: KpiProps) {
  const iconStyle = tone === 'alert' ? 'bg-alert-50 text-alert-500' : 'bg-brand-50 text-brand-600';
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-muted">{label}</p>
        <span className={`grid size-9 place-items-center rounded-xl ${iconStyle}`}>
          <Icon aria-hidden="true" className="size-[18px]" />
        </span>
      </div>
      <p className="mt-3 font-mono text-3xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted">{caption}</p>
    </>
  );
  const shell = 'block rounded-2xl border border-line bg-surface p-4 sm:p-5';
  return to ? (
    <Link to={to} className={`${shell} transition-colors hover:border-alert-200`}>
      {body}
    </Link>
  ) : (
    <article className={shell}>{body}</article>
  );
}

function KpiGrid({ data }: { data: OverviewResponse }) {
  const { documents } = data;
  return (
    <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      <Kpi icon={Blocks} label="当前区块高度" value={`#${formatCount(data.block_height)}`} caption={`通道 ${CHANNEL.name} 账本高度`} />
      <Kpi
        icon={FileText}
        label="知识文档"
        value={formatCount(documents.total)}
        caption={`已批准 ${documents.approved} · 待审核 ${documents.pending}`}
      />
      <Kpi icon={Layers} label="切片总数" value={formatCount(data.chunk_total)} caption="向量库中可检索的知识切片" />
      <Kpi
        icon={ShieldAlert}
        label="累计拦截投毒"
        value={formatCount(data.alerts_total)}
        caption="检索期验真拦截并上链存证 →"
        tone="alert"
        to="/audit"
      />
      <Kpi
        icon={ScanSearch}
        label="当前异常切片"
        value={formatCount(data.tampered_chunks)}
        caption={data.tampered_chunks > 0 ? '向量库中存在被篡改或注入的切片' : '向量库切片与链上哈希一致'}
        tone={data.tampered_chunks > 0 ? 'alert' : 'brand'}
      />
    </div>
  );
}

function OrgNode({ orgId, current, documents }: { orgId: OrgId; current: boolean; documents?: DocumentListResponse }) {
  const org = ORGANIZATIONS[orgId];
  const contributed = documents?.items.filter((doc) => doc.author_org === orgId) ?? [];
  const approved = contributed.filter((doc) => doc.status === 'APPROVED').length;
  const contributor = hasRole(orgId, 'contributor');

  return (
    <article
      aria-current={current ? 'true' : undefined}
      className={`h-full w-full rounded-2xl border bg-surface p-4 ${current ? 'border-brand-500 ring-2 ring-brand-100' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className={`size-3 rounded-full ${ORG_DOT_CLASS[orgId]}`} />
          <span className="font-bold">{org.label}</span>
          <span className="font-mono text-xs text-muted">{org.msp_id}</span>
        </span>
        {current && (
          <span className="shrink-0 rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white">
            当前身份
          </span>
        )}
      </div>
      <p className="mt-2 font-semibold">{org.name}</p>
      <p className="font-mono text-xs break-words text-muted">{org.peer}</p>
      <ul aria-label="角色" className="mt-3 flex flex-wrap gap-1.5">
        {org.roles.map((role) => (
          <li key={role} className="rounded-md bg-canvas px-2 py-0.5 text-xs font-medium">
            {ROLE_LABELS[role]}
          </li>
        ))}
      </ul>
      <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-line-soft pt-3 text-center">
        <div>
          <dt className="text-xs text-muted">贡献文档</dt>
          <dd className="font-mono text-lg font-semibold">{contributor ? contributed.length : '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{contributor ? '其中已批准' : '职责'}</dt>
          <dd className={contributor ? 'font-mono text-lg font-semibold' : 'pt-1 text-sm font-medium'}>
            {contributor ? approved : '复核 · 吊销'}
          </dd>
        </div>
      </dl>
    </article>
  );
}

function NetworkTopology({
  data,
  documents,
  currentOrg,
  health,
}: {
  data: OverviewResponse;
  documents?: DocumentListResponse;
  currentOrg: OrgId;
  health: HealthResponse | null;
}) {
  const gateway = health?.components.fabric_gateway;
  const gatewayState = gateway ? COMPONENT_STATES[gateway.status] : null;

  return (
    <section aria-labelledby="network-title" className="rounded-2xl border border-line bg-surface p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="network-title" className="text-lg font-bold">
            联盟网络拓扑
          </h2>
          <p className="mt-0.5 text-sm text-muted">Hyperledger Fabric 2.5 · {data.active_orgs} 家机构参与背书与共治</p>
        </div>
        {gateway && gatewayState && (
          <span
            title={gateway.detail ?? undefined}
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${gatewayState.className}`}
          >
            {COMPONENT_LABELS.fabric_gateway} · {gatewayState.label}
          </span>
        )}
      </div>

      <div className="mt-6 flex flex-col items-center">
        <div className="rounded-xl bg-night-900 px-5 py-2.5 text-center text-white">
          <p className="text-xs text-night-300">排序服务</p>
          <p className="font-mono text-sm font-semibold">{ORDERER.host}</p>
          <p className="text-xs text-night-200">{ORDERER.consensus}</p>
        </div>
        <span aria-hidden="true" className="h-5 w-px bg-line" />
        <div className="w-full rounded-xl border border-brand-100 bg-brand-50 px-4 py-2 text-center text-sm text-brand-700">
          通道 <span className="font-mono font-semibold">{CHANNEL.name}</span> · 链码{' '}
          <span className="font-mono font-semibold">{CHANNEL.chaincode}</span> · 区块高度{' '}
          <span className="font-mono font-semibold">#{formatCount(data.block_height)}</span>
        </div>
      </div>

      <ul className="mt-3 grid gap-3 md:mt-0 md:grid-cols-3">
        {ORG_IDS.map((orgId) => (
          <li key={orgId} className="flex flex-col items-center">
            <span aria-hidden="true" className="hidden h-5 w-px bg-line md:block" />
            <OrgNode orgId={orgId} current={orgId === currentOrg} documents={documents} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function StatusDistribution({ counts }: { counts: DocumentCounts }) {
  return (
    <section aria-labelledby="distribution-title" className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <h2 id="distribution-title" className="font-bold">
        知识文档状态分布
      </h2>
      <p className="mt-0.5 text-sm text-muted">按每份文档的最新版本统计，共 {counts.total} 份</p>
      <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
        {DISTRIBUTION.map(({ key, bar }) =>
          counts[key] > 0 ? <span key={key} className={bar} style={{ width: `${(counts[key] / counts.total) * 100}%` }} /> : null,
        )}
      </div>
      <ul className="mt-4 grid grid-cols-2 gap-2">
        {DISTRIBUTION.map(({ status, key, bar }) => (
          <li key={key} className="flex items-center justify-between gap-2 rounded-xl bg-canvas px-3 py-2">
            <span className="flex items-center gap-2 text-sm">
              <span aria-hidden="true" className={`size-2 rounded-full ${bar}`} />
              {STATUS_META[status].label}
            </span>
            <span className="font-mono font-semibold">
              {counts[key]}
              <span className="ml-1 text-xs font-normal text-muted">{percent(counts[key], counts.total)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecentDocuments({ documents, error, onRetry }: { documents?: DocumentListResponse; error: unknown; onRetry: () => void }) {
  const recent = [...(documents?.items ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 5);

  return (
    <section aria-labelledby="recent-title" className="rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="recent-title" className="font-bold">
          最新知识动态
        </h2>
        <Link to="/governance" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-600 hover:underline">
          进入知识治理
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
      {error !== undefined && !documents ? (
        <div className="mt-3">
          <ErrorPanel error={error} onRetry={onRetry} />
        </div>
      ) : !documents ? (
        <LoadingBlock />
      ) : recent.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">暂无知识文档，前往知识治理提交第一份文档。</p>
      ) : (
        <ol className="mt-2 divide-y divide-line-soft">
          {recent.map((doc) => (
            <li key={doc.doc_id} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{doc.title}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span className="font-mono">
                      {doc.doc_id} · v{doc.version}
                    </span>
                    <OrgChip orgId={doc.author_org} />
                    <span>{formatDateTime(doc.updated_at)}</span>
                  </p>
                </div>
                <StatusBadge status={doc.status} />
              </div>
              <div className="mt-2">
                <EndorsementProgress required={doc.required_approvals} approvalCount={doc.approval_count} status={doc.status} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** 联盟区块链总览：区块高度、机构节点、知识统计与拦截告警 KPI（#23）。 */
export function OverviewPage() {
  const { orgId, connection } = useSession();
  const overview = useApiQuery('overview', (api) => api.overview(), { refreshMs: REFRESH_MS });
  const documents = useApiQuery('overview-documents', (api) => api.listDocuments({ limit: 50 }), { refreshMs: REFRESH_MS });
  const data = overview.data;
  const health = 'health' in connection ? connection.health : null;
  const refreshing = overview.loading && data !== undefined;

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-10 lg:py-9">
      <header className="flex flex-wrap items-start gap-4">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-night-800 text-brand-300">
          <LayoutDashboard aria-hidden="true" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">联盟总览</h1>
          <p className="mt-1.5 max-w-3xl text-muted">三机构联盟网络、区块高度与知识库整体状态一屏掌握，每 10 秒自动刷新。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataSourceTag source={data?.data_source} />
          {data && <span className="text-xs text-muted">更新于 {formatTime(data.updated_at)}</span>}
          <button
            type="button"
            onClick={() => {
              overview.reload();
              documents.reload();
            }}
            aria-label="立即刷新"
            className="grid size-9 cursor-pointer place-items-center rounded-lg border border-line bg-surface hover:bg-canvas"
          >
            <RefreshCw aria-hidden="true" className={`size-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {overview.error !== undefined && (
        <div className="mt-6">
          <ErrorPanel error={overview.error} onRetry={overview.reload} title={data ? '刷新失败，当前显示上一次的数据' : '总览数据加载失败'} />
        </div>
      )}

      {data?.degraded && (
        <p className="mt-4 rounded-xl border border-warn-200 bg-warn-50 px-4 py-2 text-sm text-warn-700">
          后端处于降级状态，部分统计可能不完整。
        </p>
      )}

      {!data ? (
        overview.error === undefined && <LoadingBlock label="正在读取联盟账本…" />
      ) : (
        <>
          <KpiGrid data={data} />
          <div className="mt-6">
            <NetworkTopology data={data} documents={documents.data} currentOrg={orgId} health={health} />
          </div>
          <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <StatusDistribution counts={data.documents} />
            <RecentDocuments documents={documents.data} error={documents.error} onRetry={documents.reload} />
          </div>
        </>
      )}
    </div>
  );
}
