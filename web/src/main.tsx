import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { loadAppEnv } from './config/env';
import { SessionProvider } from './context/SessionProvider';
import './index.css';
import { router } from './router';

const container = document.getElementById('root');
if (!container) throw new Error('index.html 中缺少 #root 挂载节点');
const root = createRoot(container);

try {
  const env = loadAppEnv();
  root.render(
    <StrictMode>
      <SessionProvider env={env}>
        <RouterProvider router={router} />
      </SessionProvider>
    </StrictMode>,
  );
} catch (error) {
  // 配置非法时快速失败，并把原因直接展示在页面上
  root.render(
    <div role="alert" className="mx-auto max-w-xl px-6 py-20">
      <h1 className="text-2xl font-bold text-alert-700">前端配置错误</h1>
      <p className="mt-3 font-mono text-sm break-words">{error instanceof Error ? error.message : String(error)}</p>
      <p className="mt-3 text-muted">请检查仓库根目录 .env 中的 VITE_API_BASE_URL / VITE_API_MODE 后重新启动。</p>
    </div>,
  );
}
