// 将 #28 双领域语料（experiments/datasets）原样同步到 web/src/data/corpus/。
// 原因：compose 构建前端镜像时构建上下文只有 web/ 目录，无法直接引用 experiments/ 下的文件。
// 语料以 experiments/datasets 为唯一来源；src/services/demoCorpus.test.ts 会校验两份内容一致。
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(webRoot, '..', 'experiments', 'datasets');
const target = join(webRoot, 'src', 'data', 'corpus');

mkdirSync(target, { recursive: true });
for (const file of ['documents.json', 'qa_benchmark.json']) {
  copyFileSync(join(source, file), join(target, file));
  console.log(`已同步 experiments/datasets/${file} -> web/src/data/corpus/${file}`);
}
