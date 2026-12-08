import { ArrowLeft, TriangleAlert } from 'lucide-react';
import { Link, isRouteErrorResponse, useRouteError } from 'react-router';

function StatusMessage({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-20 text-center">
      <span className="grid size-14 place-items-center rounded-2xl bg-alert-50 text-alert-500">
        <TriangleAlert aria-hidden="true" className="size-7" />
      </span>
      <h1 className="mt-5 text-2xl font-bold">{title}</h1>
      <p className="mt-2 break-words text-muted">{detail}</p>
      <Link
        to="/overview"
        className="mt-6 inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 font-semibold text-white hover:bg-brand-700"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        返回联盟总览
      </Link>
    </div>
  );
}

export function NotFoundPage() {
  return <StatusMessage title="页面不存在" detail="请从左侧导航进入 5 个演示页面之一。" />;
}

/** 路由渲染出错时的兜底页面，显式展示错误而不是白屏。 */
export function RouteErrorPage() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : '未知错误';
  return (
    <div className="min-h-dvh bg-canvas">
      <StatusMessage title="页面渲染出错" detail={detail} />
    </div>
  );
}
