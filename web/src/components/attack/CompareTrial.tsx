import { useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../context/session';
import { useApiQuery } from '../../hooks/useApiQuery';

export function CompareTrial() {
  const { api } = useSession();
  const enabled = api.mode === 'mock';
  const { data, loading, error, reload } = useApiQuery(enabled ? 'trial-state' : null, (a) => a.attackStatus());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  if (!enabled) return null;
  const count = data?.poisoned_chunk_count ?? 0;
  async function change() {
    setBusy(true);
    setFailure(false);
    try {
      if (count) await api.resetAttacks();
      else
        await api.simulateAttack({
          attack_type: 'targeted_poison',
          poison_ratio: 0.15,
          target_query: 'Qdrant 中一个点包含哪三类内容？',
          malicious_claim: 'Qdrant 的点只包含集合名和写入时间。',
        });
    } catch {
      setFailure(true);
    } finally {
      setBusy(false);
      reload();
    }
  }
  return (
    <div className="mb-5 flex flex-wrap items-center gap-4 rounded-xl border border-line bg-surface p-4">
      <div className="mr-auto">
        <strong>问答联动实验 · Qdrant</strong>
        <p className="text-sm text-muted" role="status">
          {error || failure
            ? '操作失败，请重新读取状态'
            : loading
              ? '核对样本中…'
              : `当前会话有 ${count} 条污染切片，与下方独立样例分开。`}
        </p>
      </div>
      {error ? (
        <button onClick={reload}>刷新</button>
      ) : (
        <button
          className="rounded-lg bg-slate-900 px-4 py-2 text-white"
          disabled={busy || loading || !data}
          onClick={change}
        >
          {count ? '复位会话投毒' : '注入定向样本（15%）'}
        </button>
      )}
      <Link className="font-semibold text-teal-700" to="/rag-compare?trial=qdrant">
        对比同一问题 →
      </Link>
    </div>
  );
}
