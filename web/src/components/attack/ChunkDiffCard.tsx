import type { ChunkEvidence } from './attackSamples'
import './ChunkDiffCard.css'

const reasonLabels: Record<string, string> = {
  HASH_MISMATCH: '候选切片的摘要与登记记录不符。',
  NOT_APPROVED: '该切片尚未通过审核。',
  REVOKED_OR_STALE: '该切片已被吊销或版本已过期。',
  UNREGISTERED: '该切片没有登记记录。',
}

function splitChange(before: string, after: string) {
  const original = Array.from(before)
  const observed = Array.from(after)
  const limit = Math.min(original.length, observed.length)
  let start = 0
  let end = 0

  while (start < limit && original[start] === observed[start]) start++
  while (end < limit - start && original[original.length - 1 - end] === observed[observed.length - 1 - end]) {
    end++
  }

  return {
    prefix: original.slice(0, start).join(''),
    removed: original.slice(start, original.length - end).join(''),
    added: observed.slice(start, observed.length - end).join(''),
    suffix: original.slice(original.length - end).join(''),
  }
}

export default function ChunkDiffCard({ evidence }: { evidence: ChunkEvidence }) {
  const { chunkId, before, after, beforeHash, afterHash, reason } = evidence
  const change = before !== null && before !== after ? splitChange(before, after) : null

  return (
    <article className="attack-diff" aria-label={`切片 ${chunkId} 的对比证据`}>
      <header className="attack-diff__header">
        <h3 className="attack-diff__title">切片 <code>{chunkId}</code></h3>
        <p className="attack-diff__reason">
          {reasonLabels[reason] ?? '此切片附有其他核验原因。'} <code>{reason}</code>
        </p>
      </header>
      {before === after && <p className="attack-diff__note">候选文本与登记原文一致。</p>}
      <div className="attack-diff__columns">
        <section className="attack-diff__side attack-diff__side--before">
          <h4 className="attack-diff__label">登记记录</h4>
          <p className="attack-diff__text">
            {before === null ? '无登记原文。' : change ? <>
              {change.prefix}{change.removed && <del>{change.removed}</del>}{change.suffix}
            </> : before}
          </p>
          <div className="attack-diff__hash">
            <span>登记记录 SHA-256</span>
            {beforeHash === null ? <span>无登记摘要</span> : <code>{beforeHash}</code>}
          </div>
        </section>
        <section className="attack-diff__side attack-diff__side--after">
          <h4 className="attack-diff__label">候选切片</h4>
          <p className="attack-diff__text">
            {before === null ? <ins>{after}</ins> : change ? <>
              {change.prefix}{change.added && <ins>{change.added}</ins>}{change.suffix}
            </> : after}
          </p>
          <div className="attack-diff__hash">
            <span>候选切片 SHA-256</span>
            <code>{afterHash}</code>
          </div>
        </section>
      </div>
    </article>
  )
}
