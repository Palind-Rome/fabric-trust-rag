import { createContext, useContext } from 'react';
import type { OrgProfile } from '../config/orgs';
import type { ApiClient, ApiMode } from '../services/api';
import type { OrgId } from '../types/api';
import type { ConnectionState } from './connection';

export interface Session {
  /** 当前操作机构（所有请求自动携带 `X-Org-Id`）。 */
  orgId: OrgId;
  org: OrgProfile;
  setOrgId: (orgId: OrgId) => void;
  apiMode: ApiMode;
  setApiMode: (mode: ApiMode) => void;
  apiBaseUrl: string;
  /** 绑定了当前机构身份与数据源模式的 API Client。 */
  api: ApiClient;
  connection: ConnectionState;
  refreshConnection: () => void;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession 必须在 <SessionProvider> 内使用');
  return session;
}
