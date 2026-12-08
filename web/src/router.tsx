import { Navigate, createBrowserRouter } from 'react-router';
import { AppLayout } from './layouts/AppLayout';
import AttackLabPage from './pages/AttackLabPage';
import { AuditPage, GovernancePage, OverviewPage, RagComparePage } from './pages/placeholders';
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
      { path: 'audit', element: <AuditPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
