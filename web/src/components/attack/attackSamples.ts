export type AttackType = 'tamper_text' | 'unapproved_inject' | 'stale_version' | 'targeted_poison';
export type SampleDomain = 'medical' | 'education';

export type ChunkEvidence = Readonly<{
  chunkId: string;
  before: string | null;
  after: string;
  beforeHash: string | null;
  afterHash: string;
  reason: string;
}>;

export const SAMPLE_SIZE = 20;

type Passage = { text: string; hash: string };
type Sample = { published: Passage; observed: Passage };

// 两份虚构借阅指引的预录快照。摘要对应同一条记录中展示的 UTF-8 文本。
const samples: Record<SampleDomain, readonly Sample[]> = {
  medical: [
    {
      published: {
        text: '院史目录可在一层阅览区查阅。',
        hash: '52c46cc98534539df289415d9f9968b87820f172c91595ef58845016fb00eb99',
      },
      observed: {
        text: '院史目录可在二层阅览区查阅。',
        hash: '19bb37edb899ed022f4b4daa6e3fb1b67a46a61feb558ec8f9867195fcb656be',
      },
    },
    {
      published: {
        text: '影像展览的纸质图册收录在蓝色资料夹。',
        hash: 'fcd516125b77514a775ba6f33825453fd530e7edb8d023940848b0dc30904005',
      },
      observed: {
        text: '影像展览的纸质图册收录在绿色资料夹。',
        hash: '87b905fa599e2af75819416b6fa6e338a565042c49dadbc6d63cf149feb3ddfb',
      },
    },
    {
      published: {
        text: '往期院刊可在每周三下午借阅。',
        hash: '31670bc3c438c603bad5cf87b5016956937a27b2613243fc21c8a46a7a71f468',
      },
      observed: {
        text: '往期院刊可在每周五下午借阅。',
        hash: '2bcbd5b05f332395290650373f7c218d9f358d07b55f446f82d3e9d726f8915d',
      },
    },
    {
      published: {
        text: '归还院史资料时，请放入东侧归还箱。',
        hash: '0380f7a44314b1a09435f58c813d74906e72bcbaa66cc822cac02d9285cf76da',
      },
      observed: {
        text: '归还院史资料时，请放入西侧归还箱。',
        hash: 'b2ab06d618a03268a9ea1b69d44f36843557ff46c977c16fd494b1718a829e48',
      },
    },
    {
      published: {
        text: '口述史访谈索引按年份排列。',
        hash: '1fe782754d9729bee382263e83693c04ada48e8a4287da87b3308d0aba03f9b5',
      },
      observed: {
        text: '口述史访谈索引按姓名排列。',
        hash: '28eb34fc8d54fee485bc43b83ccb9966885f7bc2fc83ec8ce3ab209c34706ef9',
      },
    },
    {
      published: {
        text: '展陈海报的电子副本归入展览目录。',
        hash: '2cf529f8a16a08c194c38abce0f7be3b2d90f66e1ec4f6918a05e238ff90800d',
      },
      observed: {
        text: '展陈海报的电子副本归入讲座目录。',
        hash: 'c045d24e3c8232b40523851e7d97c90f1f91eb83fac8e5394af1ecb547817ae8',
      },
    },
  ],
  education: [
    {
      published: {
        text: '课程讲义存放在明理楼 201 室。',
        hash: 'b1387243f915512be0a9b2d476d999e98eec571f171d48f9f1eeab5e1fc8ccba',
      },
      observed: {
        text: '课程讲义存放在明理楼 203 室。',
        hash: '0b501cc497bea306c87541b0009005a0b2d1c54bef87a7479e9510e10cbbe269',
      },
    },
    {
      published: {
        text: '教学研讨会的议程收录在秋季资料册。',
        hash: '8903255ee6d3ec8145b0cb0a1d58b6d918eb43bcb7e9c1096af83615045d7137',
      },
      observed: {
        text: '教学研讨会的议程收录在春季资料册。',
        hash: '597ff7510692e33236a720fac1088000c2a7ec1774e1d000f80ca1ed6ec56709',
      },
    },
    {
      published: {
        text: '教师工作坊的资料可在周一借阅。',
        hash: '4242eca55a2e2fdc532d8788b4a2ac0ce38dd8ce76aa859c64bc4957c6107ccb',
      },
      observed: {
        text: '教师工作坊的资料可在周四借阅。',
        hash: '5ec55260b919bce213133917c0a93216c49354727fb7ddfbb15db77d826b6730',
      },
    },
    {
      published: {
        text: '课程样书归还至南区阅览台。',
        hash: '3f41c574c5d8b5a865ac7ac3a65a4663a5fbf6335f0109f7523971df3c020f26',
      },
      observed: {
        text: '课程样书归还至北区阅览台。',
        hash: '6c983f27421f69c36eafed89d07192ae44ecd22fda9c0f5ded1bdf1b1069a597',
      },
    },
    {
      published: {
        text: '教研年报目录按学年编排。',
        hash: '684f8102bbd7f270ab6b0bb56862c6ab9028a7bc72b1fe6d5a515c00e3655a2f',
      },
      observed: {
        text: '教研年报目录按学期编排。',
        hash: '9a35fead074794d364b0b96f797d6372433a14795364b8c4ceb09077cb0da34c',
      },
    },
    {
      published: {
        text: '教学案例卡片归入实践教学卷。',
        hash: '810469f9aa705570e4888f100c789762b71a3dbd81f8647f61c9d5e92469b194',
      },
      observed: {
        text: '教学案例卡片归入课程设计卷。',
        hash: 'bdc7ead45d686aa8843764d1249eeb3895b055eae40d1268cdbb722e6bbe9e59',
      },
    },
  ],
};

// baseline 指该切片在对应版本的登记文本。缺少登记时没有可比较的原文。
type Snapshot = {
  docId: string;
  version: number;
  baseline: keyof Sample | null;
  reason: string;
};

const snapshots: Record<AttackType, Snapshot> = {
  tamper_text: { docId: 'archive', version: 2, baseline: 'published', reason: 'HASH_MISMATCH' },
  unapproved_inject: { docId: 'archive', version: 3, baseline: 'observed', reason: 'NOT_APPROVED' },
  stale_version: { docId: 'archive', version: 1, baseline: 'observed', reason: 'REVOKED_OR_STALE' },
  targeted_poison: { docId: 'unregistered-note', version: 1, baseline: null, reason: 'UNREGISTERED' },
};

export function getSampleEvidence(
  domain: SampleDomain,
  kind: AttackType,
  percent: number,
): readonly ChunkEvidence[] {
  if (!Number.isInteger(percent) || percent < 5 || percent > 30 || percent % 5 !== 0) {
    throw new RangeError('请选择 5% 至 30% 之间的 5% 整数档位。');
  }

  const snapshot = snapshots[kind];
  const count = SAMPLE_SIZE * percent / 100;
  return samples[domain].slice(0, count).map((sample, index) => {
    const reference = snapshot.baseline === null ? null : sample[snapshot.baseline];
    return {
      chunkId: `${domain}-${snapshot.docId}#v${snapshot.version}#${index}`,
      before: reference?.text ?? null,
      after: sample.observed.text,
      beforeHash: reference?.hash ?? null,
      afterHash: sample.observed.hash,
      reason: snapshot.reason,
    };
  });
}
