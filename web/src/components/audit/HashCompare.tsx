import { CircleCheck, CircleX } from 'lucide-react';
import { differingChars, hashDiff } from '../../lib/audit';

function HighlightedHash({ value, reference, tone }: { value: string; reference: string; tone: 'brand' | 'alert' }) {
  const mark = tone === 'brand' ? 'bg-brand-100 text-brand-700' : 'bg-alert-200 text-alert-700';
  return (
    <>
      {hashDiff(value, reference).map((segment, index) =>
        segment.changed ? (
          <mark key={index} className={`rounded-sm ${mark}`}>
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** 链上登记哈希与实际哈希逐字符比对，不同位置高亮。 */
export function HashCompare({
  expected,
  observed,
  expectedLabel = '链上登记的 SHA-256',
  observedLabel = '检索到的切片 SHA-256',
}: {
  expected: string;
  observed: string;
  expectedLabel?: string;
  observedLabel?: string;
}) {
  const matches = Boolean(expected) && expected === observed;
  const diff = differingChars(expected, observed);

  return (
    <div className="space-y-2 text-xs">
      <div>
        <p className="text-muted">{expectedLabel}</p>
        <p className="mt-0.5 rounded-lg bg-brand-50 px-2.5 py-1.5 font-mono leading-relaxed break-all">
          {expected ? <HighlightedHash value={expected} reference={observed} tone="brand" /> : <span className="text-muted">链上没有登记记录</span>}
        </p>
      </div>
      <div>
        <p className="text-muted">{observedLabel}</p>
        <p className="mt-0.5 rounded-lg bg-alert-50 px-2.5 py-1.5 font-mono leading-relaxed break-all">
          <HighlightedHash value={observed} reference={expected} tone="alert" />
        </p>
      </div>
      <p className={`flex items-center gap-1.5 font-semibold ${matches ? 'text-brand-700' : 'text-alert-700'}`}>
        {matches ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
        {matches ? '两个哈希完全一致' : expected ? `64 位中有 ${diff} 位不同（已高亮）` : '无法与链上记录比对'}
      </p>
      {!matches && expected && diff >= 32 && (
        <p className="text-muted">SHA-256 具有雪崩效应：原文哪怕只改动一个字，哈希也会几乎完全不同。</p>
      )}
    </div>
  );
}
