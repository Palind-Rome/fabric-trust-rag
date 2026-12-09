import { ArrowDown, CircleCheck, CircleX } from 'lucide-react';
import { merkleProof } from '../../lib/crypto';
import { shortHash } from '../../lib/format';

const SIDE_LABEL = { left: '左侧兄弟节点', right: '右侧兄弟节点', self: '奇数层末节点，与自身' } as const;

/** 第 chunkIndex 个切片到 Merkle 根的证明路径，逐层展示合并过程并与链上根比对。 */
export function MerkleProofView({ chunkHashes, chunkIndex, merkleRoot }: { chunkHashes: string[]; chunkIndex: number; merkleRoot: string }) {
  let steps: ReturnType<typeof merkleProof>;
  try {
    steps = merkleProof(chunkHashes, chunkIndex);
  } catch (error) {
    return <p className="text-sm text-alert-700">无法构建证明路径：{error instanceof Error ? error.message : String(error)}</p>;
  }
  const computedRoot = steps.length ? steps[steps.length - 1].parent : chunkHashes[chunkIndex];
  const matches = computedRoot === merkleRoot;

  return (
    <ol className="space-y-1.5 text-xs">
      <li className="rounded-lg bg-canvas px-2.5 py-1.5">
        <span className="text-muted">叶子：切片 #{chunkIndex} 的 SHA-256</span>
        <p className="font-mono" title={chunkHashes[chunkIndex]}>
          {shortHash(chunkHashes[chunkIndex], 16, 8)}
        </p>
      </li>
      {steps.map((step) => (
        <li key={step.level}>
          <ArrowDown aria-hidden="true" className="mx-auto size-3.5 text-muted" />
          <div className="rounded-lg bg-canvas px-2.5 py-1.5">
            <span className="text-muted">
              第 {step.level + 1} 层：与{SIDE_LABEL[step.position]} <span className="font-mono">{shortHash(step.sibling, 8, 4)}</span> 合并
            </span>
            <p className="font-mono" title={step.parent}>
              {shortHash(step.parent, 16, 8)}
            </p>
          </div>
        </li>
      ))}
      <li className={`flex items-center gap-1.5 pt-1 font-semibold ${matches ? 'text-brand-700' : 'text-alert-700'}`}>
        {matches ? <CircleCheck aria-hidden="true" className="size-4" /> : <CircleX aria-hidden="true" className="size-4" />}
        {matches ? '逐层复算得到的根与链上 Merkle 根一致' : '复算得到的根与链上 Merkle 根不一致'}
      </li>
    </ol>
  );
}
