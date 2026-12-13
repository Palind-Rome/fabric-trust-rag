import { CompareTrial } from '../components/attack/CompareTrial';
import { useId, useState } from 'react';
import ChunkDiffCard from '../components/attack/ChunkDiffCard';
import { getSampleEvidence, SAMPLE_SIZE } from '../components/attack/attackSamples';
import type { AttackType, SampleDomain } from '../components/attack/attackSamples';
import './AttackLabPage.css';

const scenarios: Record<AttackType, { label: string; description: string }> = {
  tamper_text: { label: '文本篡改', description: '对照原文，查看摘要变化' },
  unapproved_inject: { label: '未审核注入', description: '核对候选切片的审核记录' },
  stale_version: { label: '过期版本', description: '追踪已经替换的旧版切片' },
  targeted_poison: { label: '定向高相似度', description: '检查与提问相似的无凭证切片' },
};

type Selection = { domain: SampleDomain; kind: AttackType; percent: number };
const presets = {
  medical: { label: '医疗档案', title: '医院院史档案借阅指引', kind: 'tamper_text', percent: 15 },
  education: { label: '高校教研', title: '高校教研资料借阅指引', kind: 'stale_version', percent: 20 },
} as const;

function presetSelection(domain: SampleDomain): Selection {
  const { kind, percent } = presets[domain];
  return { domain, kind, percent };
}

export default function AttackLabPage() {
  const id = useId();
  const [draft, setDraft] = useState<Selection>(() => presetSelection('medical'));
  const [applied, setApplied] = useState<Selection | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const records = applied ? getSampleEvidence(applied.domain, applied.kind, applied.percent) : [];
  const evidence = records[selectedIndex];
  const affected = records.length;

  return (
    <section className="attack-lab" aria-labelledby={id + '-title'}>
      <header className="al-header">
        <div>
          <h1 id={id + '-title'}>投毒攻防实验室</h1>
          <p>对比切片原文、审核记录与 SHA-256，定位知识库中的异常。</p>
        </div>
        <span className="al-source"><i aria-hidden="true" />本地演示样例</span>
      </header>

      <CompareTrial />
      <div className="al-workspace">
        <form className="al-panel al-controls" onSubmit={(event) => {
          event.preventDefault();
          setApplied(draft);
          setSelectedIndex(0);
        }}>
          <h2>实验配置</h2>
          <fieldset>
            <legend>案例预设</legend>
            <div className="al-presets">
              {(Object.keys(presets) as SampleDomain[]).map((domain) => (
                <label key={domain} className="al-option al-preset">
                  <input type="radio" name={id + '-domain'} checked={draft.domain === domain}
                    onChange={() => setDraft(presetSelection(domain))} />
                  {presets[domain].label}
                </label>
              ))}
            </div>
            <p className="al-preset-title">《{presets[draft.domain].title}》</p>
          </fieldset>

          <fieldset>
            <legend>攻击类型</legend>
            <div className="al-scenarios">
              {(Object.keys(scenarios) as AttackType[]).map((kind) => (
                <label key={kind} className="al-option al-scenario">
                  <input type="radio" name={id + '-kind'} checked={draft.kind === kind}
                    aria-label={scenarios[kind].label}
                    onChange={() => setDraft({ ...draft, kind })} />
                  <span><strong>{scenarios[kind].label}</strong><small>{scenarios[kind].description}</small></span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="al-ratio">
            <div><label htmlFor={id + '-ratio'}>投毒比例</label><output htmlFor={id + '-ratio'}>{draft.percent}%</output></div>
            <input id={id + '-ratio'} type="range" min={5} max={30} step={5} value={draft.percent}
              aria-valuetext={draft.percent + '%'}
              onChange={(event) => setDraft({ ...draft, percent: Number(event.target.value) })} />
            <div className="al-scale" aria-hidden="true"><span>5%</span><span>30%</span></div>
          </div>
          <div className="al-actions">
            <button type="submit" className="al-run">运行演示</button>
            <button type="button" className="al-reset" disabled={!applied}
              onClick={() => { setApplied(null); setSelectedIndex(0); }}>恢复干净样本</button>
          </div>
        </form>

        <div className="al-results">
          <section className="al-summary" aria-label="样本状态">
            <div className="al-summary-head">
              <h2>样本状态</h2>
              <span className={affected ? 'al-flag al-flag-alert' : 'al-flag'}>{affected ? '发现异常' : '样本干净'}</span>
            </div>
            <div className="al-count" aria-live="polite" aria-atomic="true">
              <strong>{affected}</strong><span>/ {SAMPLE_SIZE} 条切片受影响</span>
            </div>
            <div className="al-distribution" aria-hidden="true">
              {Array.from({ length: SAMPLE_SIZE }, (_, index) => (
                <span key={index} className={index < affected ? 'al-affected' : undefined} />
              ))}
            </div>
            <div className="al-summary-foot">
              <span>{applied ? presets[applied.domain].label + ' · ' + scenarios[applied.kind].label : '干净基线'}</span>
              <strong>实际占比 {affected / SAMPLE_SIZE * 100}%</strong>
            </div>
          </section>

          <section className="al-panel al-evidence" aria-labelledby={id + '-evidence'}>
            <div className="al-evidence-head">
              <h2 id={id + '-evidence'}>切片证据</h2>
              {evidence && (
                <label className="al-choose">查看切片
                  <select value={selectedIndex} onChange={(event) => setSelectedIndex(Number(event.target.value))}>
                    {records.map((record, index) => <option value={index} key={record.chunkId}>{index + 1} / {affected}</option>)}
                  </select>
                </label>
              )}
            </div>
            {evidence ? <ChunkDiffCard evidence={evidence} /> : (
              <div className="al-empty">
                <strong>暂无异常切片</strong>
                <p>选择案例并运行演示，即可逐条查看原文、样本文本与哈希。</p>
              </div>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
