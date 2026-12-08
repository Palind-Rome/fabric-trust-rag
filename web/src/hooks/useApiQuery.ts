import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { useSession } from '../context/session';
import type { ApiClient } from '../services/api';

interface QueryState<T> {
  key: string;
  data?: T;
  error?: unknown;
}

export interface ApiQuery<T> {
  /** 最近一次成功的数据；重新加载期间保留旧数据，避免界面闪烁。 */
  data: T | undefined;
  /** 当前请求的错误（仍保留上一份成功数据）。 */
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/**
 * 通过当前会话的 API Client 加载数据。
 * - `key` 为 null 时暂停请求（用于依赖其他查询结果的场景）；
 * - 机构身份或数据源切换时自动重新请求；
 * - `refreshMs` 设置后定时刷新，便于答辩时多屏同步展示链上变化。
 */
export function useApiQuery<T>(
  key: string | null,
  load: (api: ApiClient) => Promise<T>,
  options: { refreshMs?: number } = {},
): ApiQuery<T> {
  const { api } = useSession();
  const [state, setState] = useState<QueryState<T> | null>(null);
  const [round, setRound] = useState(0);
  const requestKey = key === null ? null : `${key}|${api.mode}|${api.orgId}|${round}`;
  const fetchData = useEffectEvent(() => load(api));

  useEffect(() => {
    if (requestKey === null) return;
    let cancelled = false;
    fetchData().then(
      (data) => {
        if (!cancelled) setState({ key: requestKey, data });
      },
      (error: unknown) => {
        if (!cancelled) setState((previous) => ({ key: requestKey, data: previous?.data, error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey]);

  const { refreshMs } = options;
  useEffect(() => {
    if (!refreshMs || key === null) return;
    const timer = window.setInterval(() => setRound((value) => value + 1), refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshMs, key]);

  const reload = useCallback(() => setRound((value) => value + 1), []);
  const current = state !== null && state.key === requestKey;

  return {
    data: state?.data,
    error: current ? state.error : undefined,
    loading: requestKey !== null && !current,
    reload,
  };
}
