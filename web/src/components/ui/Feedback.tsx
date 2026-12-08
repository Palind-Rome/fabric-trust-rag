import { CircleCheck, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { ApiError, describeError } from '../../services/errors';

/** 请求失败时的显式错误面板（Fail Fast：不吞错误、不显示假数据）。 */
export function ErrorPanel({ error, onRetry, title = '数据加载失败' }: { error: unknown; onRetry?: () => void; title?: string }) {
  const code = error instanceof ApiError ? error.code : null;
  return (
    <div role="alert" className="flex flex-wrap items-start gap-3 rounded-2xl border border-alert-200 bg-alert-50 px-4 py-3 text-alert-700">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">
          {title}
          {code && <code className="ml-2 font-mono text-xs font-normal">{code}</code>}
        </p>
        <p className="mt-0.5 break-words">{describeError(error)}</p>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-alert-200 bg-surface px-3 py-1.5 text-sm font-semibold hover:bg-alert-50"
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          重试
        </button>
      )}
    </div>
  );
}

export function LoadingBlock({ label = '正在加载…', className = '' }: { label?: string; className?: string }) {
  return (
    <div role="status" className={`flex items-center justify-center gap-2 py-10 text-sm text-muted ${className}`}>
      <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
      {label}
    </div>
  );
}

export type NoticeTone = 'ok' | 'alert';

/** 操作结果提示，配合 aria-live 区域使用。 */
export function Notice({ tone, children }: { tone: NoticeTone; children: ReactNode }) {
  const Icon = tone === 'ok' ? CircleCheck : TriangleAlert;
  const styles = tone === 'ok' ? 'border-brand-100 bg-brand-50 text-brand-700' : 'border-alert-200 bg-alert-50 text-alert-700';
  return (
    <div className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-sm ${styles}`}>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}
