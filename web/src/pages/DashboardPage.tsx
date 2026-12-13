import { useEffect, useRef, useState } from 'react';
import { useApiQuery } from '../hooks/useApiQuery';
import sample from './summary.json';

type Row = (typeof sample.security)[number] & { ragas?: Record<string, { mean: number | null }> };
type Summary = Omit<typeof sample, 'security' | 'data_source'> & { security: Row[]; data_source: string };
const modes = ['traditional', 'basic_blockchain', 'trusted'];
const names = ['传统', '基础链', '可信'];
type Values = (number | null)[];
function Chart({
  title,
  labels,
  series,
  line = false,
  percent = false,
}: {
  title: string;
  labels: string[];
  series: [string, Values][];
  line?: boolean;
  percent?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current!;
    let dispose = () => {};
    let active = true;
    import('./chartRuntime').then(({ init }) => {
      if (!active) return;
      const chart = init(node);
      chart.setOption({
        animation: false,
        color: ['#ca593a', '#4766c6', '#008574'],
        tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' },
        legend: { bottom: 0, type: 'scroll' },
        grid: { left: 12, right: 20, top: 20, bottom: 44, containLabel: true },
        xAxis: { type: 'category', data: labels, axisLabel: { interval: 0 } },
        yAxis: {
          type: 'value',
          min: 0,
          max: percent ? 100 : undefined,
          axisLabel: { formatter: percent ? '{value}%' : '{value}' },
        },
        series: series.map(([name, data], i) => ({
          name,
          type: line ? 'line' : 'bar',
          symbol: ['circle', 'diamond', 'triangle'][i],
          symbolSize: 11 - i * 3,
          lineStyle: { type: i === 1 ? 'dashed' : 'solid' },
          barMaxWidth: 42,
          data: data.map((n) => (n == null ? null : +(n * (percent ? 100 : 1)).toFixed(3))),
        })),
      });
      const observer = new ResizeObserver(() => chart.resize());
      observer.observe(node);
      dispose = () => {
        observer.disconnect();
        chart.dispose();
      };
    });
    return () => {
      active = false;
      dispose();
    };
  }, [labels, series, line, percent]);
  return (
    <figure className="min-w-0 rounded-2xl border border-line bg-white p-4 text-slate-900">
      <figcaption className="font-semibold">{title}</figcaption>
      <div ref={ref} className="h-64" role="img" aria-label={title} />
    </figure>
  );
}
function usable(x: unknown): x is Summary {
  const s = x as Summary;
  const v = s?.performance?.verification?.scenarios;
  return (
    typeof s?.data_source === 'string' &&
    Array.isArray(s.security) &&
    s.security.length > 0 &&
    s.security.every(
      (r) =>
        Number.isFinite(r?.ratio_pct) &&
        modes.includes(r.mode) &&
        [r.asr, r.pir, r.fpr].every((n) => n === null || Number.isFinite(n)),
    ) &&
    [v?.direct, v?.cached].every((a) => [a?.p50_ms, a?.p95_ms, a?.p99_ms, a?.tps].every(Number.isFinite)) &&
    Number.isFinite(s.performance?.gateway_write?.tps)
  );
}
export function ExperimentMetricsSection() {
  const { data, error, loading, reload } = useApiQuery('experiment-summary', (a) => a.experimentMetrics());
  const [ratio, setRatio] = useState(0);
  const result = data?.available && usable(data.metrics) ? data.metrics : null;
  const s: Summary = result ?? sample;
  const ratios = [...new Set(s.security.map((r) => r.ratio_pct))].sort((a, b) => a - b);
  const selected = ratios.includes(ratio) ? ratio : ratios[0];
  const row = (m: string, p: number) => s.security.find((r) => r.mode === m && r.ratio_pct === p);
  const series = (key: 'pir' | 'asr' | 'fpr') =>
    modes.map((m, i): [string, Values] => [names[i], ratios.map((p) => row(m, p)?.[key] ?? null)]);
  const { direct: d, cached: c } = s.performance.verification.scenarios;
  const trial = Array.isArray(s.model_trial?.groups) ? s.model_trial : null;
  const quality = (m: string, p: number): Row['ragas'] =>
    trial?.groups.find((r) => r.mode === m && r.ratio_pct === p)?.ragas ?? row(m, p)?.ragas;
  const metrics = Object.keys(quality(modes[0], selected) ?? {});
  return (
    <section id="metrics" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">实验评估指标</h2>
        <button className="rounded-lg border border-line px-3 py-2" onClick={reload}>
          刷新结果
        </button>
      </div>
      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-100" role="status">
          读取实验结果中…
        </div>
      ) : (
        <>
          <p role="status" className="text-sm text-muted">
            {result
              ? '接口汇总'
              : (error ? '接口请求失败' : data?.available ? '数据格式不完整' : '暂无实验结果') +
                '，展示离线样例'}{' '}
            · {s.data_source === 'mock' ? '仿真数据 (mock)' : s.data_source} · {s.generated_at}
          </p>
          {trial && (
            <p className="text-sm">模拟基准的 ASR 按完整原句匹配。OpenAI 回放另列原句与语义结果，语义采纳由 GPT-4.1 判定。</p>
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            {(['pir', 'asr', 'fpr'] as const).map((k, i) => (
              <Chart
                key={k}
                title={['投毒拦截率 PIR', '攻击成功率 ASR', '误报率 FPR'][i] + ' × 名义投毒比例'}
                line
                percent
                labels={ratios.map((p) => p + '%')}
                series={series(k)}
              />
            ))}
            <div className="min-w-0">
              <label>
                质量评测档位{' '}
                <select value={selected} onChange={(e) => setRatio(+e.target.value)}>
                  {ratios.map((p) => (
                    <option key={p} value={p}>
                      {p}%
                    </option>
                  ))}
                </select>
              </label>
              {trial && (
                <p className="my-2 text-sm text-muted">
                  模拟检索 · {trial.generator} 生成与评审 · 相同输入复用评分
                </p>
              )}
              {metrics.length ? (
                <Chart
                  title="RAGAs 均分"
                  labels={names}
                  series={metrics.map((k) => [
                    (
                      {
                        faithfulness: '忠实度',
                        answer_relevancy: '答案相关性',
                        llm_context_precision_with_reference: '上下文精确率',
                        context_precision: '上下文精确率',
                        context_recall: '上下文召回率',
                      } as Record<string, string>
                    )[k] ?? k,
                    modes.map((m) => quality(m, selected)?.[k]?.mean ?? null),
                  ])}
                />
              ) : (
                <p className="mt-4 rounded-xl border border-line p-5">
                  RAGAs 尚未评测。忠实度、答案相关性、上下文精确率和召回率均无评分。
                </p>
              )}
              <p className="mt-3 text-sm text-muted">
                曲线重合时悬停查看各模式。缺失值留空，分母为零时不计算比率。
              </p>
            </div>
            {trial && (
              <Chart
                title="OpenAI 回放 · 目标原句命中率"
                labels={ratios.map((p) => p + '%')}
                line
                percent
                series={modes.map((m, i) => [
                  names[i],
                  ratios.map((p) => trial.groups.find((g) => g.mode === m && g.ratio_pct === p)?.asr ?? null),
                ])}
              />
            )}
            {trial && (
              <Chart
                title="OpenAI 回放 · 语义采纳率"
                labels={ratios.map((p) => p + '%')}
                line
                percent
                series={modes.map((m, i) => [
                  names[i],
                  ratios.map((p) => trial.groups.find((g) => g.mode === m && g.ratio_pct === p)?.adoption_rate ?? null),
                ])}
              />
            )}
            <Chart
              title="批量验真延迟（ms）"
              labels={['P50', 'P95', 'P99']}
              series={[
                ['直查', [d.p50_ms, d.p95_ms, d.p99_ms]],
                ['缓存', [c.p50_ms, c.p95_ms, c.p99_ms]],
              ]}
            />
            <Chart
              title="吞吐量（成功请求 / 秒）"
              labels={['直查', '缓存', '登记写入']}
              series={[['TPS', [d.tps, c.tps, s.performance.gateway_write.tps]]]}
            />
          </div>
        </>
      )}
    </section>
  );
}
