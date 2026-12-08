import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { isApiMode, type AppEnv } from '../config/env';
import { DEFAULT_ORG_ID, ORGANIZATIONS, isOrgId } from '../config/orgs';
import { readPreference, writePreference } from '../lib/storage';
import { createApiClient, type ApiMode } from '../services/api';
import { MockBackend } from '../services/mockBackend';
import type { OrgId } from '../types/api';
import { connectionFromProbe, type ConnectionState } from './connection';
import { SessionContext, type Session } from './session';

const ORG_KEY = 'fabric-trust-rag.org-id';
const MODE_KEY = 'fabric-trust-rag.api-mode';
const PROBE_INTERVAL_MS = 15_000;

export function SessionProvider({ env, children }: { env: AppEnv; children: ReactNode }) {
  const [orgId, setOrgIdState] = useState<OrgId>(() => readPreference(ORG_KEY, isOrgId) ?? DEFAULT_ORG_ID);
  const [apiMode, setApiModeState] = useState<ApiMode>(() => readPreference(MODE_KEY, isApiMode) ?? env.apiMode);
  const [connection, setConnection] = useState<ConnectionState>({ status: 'checking' });
  const [probeRound, setProbeRound] = useState(0);
  // 内置演示账本在整个会话内共享，切换机构身份不会丢失演示操作
  const [mock] = useState(() => new MockBackend());

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: env.apiBaseUrl,
        mode: apiMode,
        orgId,
        mock,
        onOrigin: (event) => {
          if (event.origin === 'builtin' && event.reason !== 'forced') {
            setConnection((previous) =>
              previous.status === 'fallback'
                ? previous
                : { status: 'fallback', error: '请求回退到内置演示数据', checkedAt: new Date().toISOString() },
            );
          }
        },
      }),
    [env.apiBaseUrl, apiMode, orgId, mock],
  );

  useEffect(() => {
    let cancelled = false;
    const probe = () => {
      api
        .probe()
        .then((result) => {
          if (!cancelled) setConnection(connectionFromProbe(result, apiMode, new Date()));
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setConnection({
              status: 'error',
              error: error instanceof Error ? error.message : String(error),
              checkedAt: new Date().toISOString(),
            });
          }
        });
    };
    probe();
    const timer = window.setInterval(probe, PROBE_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api, apiMode, probeRound]);

  const setOrgId = useCallback((next: OrgId) => {
    setOrgIdState(next);
    writePreference(ORG_KEY, next);
  }, []);

  const setApiMode = useCallback((next: ApiMode) => {
    setApiModeState(next);
    setConnection({ status: 'checking' });
    writePreference(MODE_KEY, next);
  }, []);

  const refreshConnection = useCallback(() => {
    setConnection({ status: 'checking' });
    setProbeRound((round) => round + 1);
  }, []);

  const session = useMemo<Session>(
    () => ({
      orgId,
      org: ORGANIZATIONS[orgId],
      setOrgId,
      apiMode,
      setApiMode,
      apiBaseUrl: env.apiBaseUrl,
      api,
      connection,
      refreshConnection,
    }),
    [orgId, setOrgId, apiMode, setApiMode, env.apiBaseUrl, api, connection, refreshConnection],
  );

  return <SessionContext value={session}>{children}</SessionContext>;
}
