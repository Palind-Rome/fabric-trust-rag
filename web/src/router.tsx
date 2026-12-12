import { Navigate, createBrowserRouter } from 'react-router';
import { AppLayout } from './layouts/AppLayout';
import AttackLabPage from './pages/AttackLabPage';
import { AuditTimelinePage } from './pages/AuditTimelinePage';
import { GovernancePage } from './pages/GovernancePage';
import { OverviewPage } from './pages/OverviewPage';
import { RagComparePage } from './pages/RagComparePage';
import { NotFoundPage, RouteErrorPage } from './pages/StatusPages';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <Navigate to="/overview" replace /> },
      { path: 'overview', element: <OverviewPage /> },
      { path: 'governance', element: <GovernancePage /> },
      { path: 'attack-lab', element: <AttackLabPage /> },
      { path: 'rag-compare', element: <RagComparePage /> },
      { path: 'audit', element: <AuditTimelinePage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
