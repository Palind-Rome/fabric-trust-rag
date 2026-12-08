import {
  ClipboardCheck,
  Columns3,
  FlaskConical,
  LayoutDashboard,
  ScrollText,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  path: string;
  label: string;
  caption: string;
  icon: LucideIcon;
}

/** 演示大屏的 5 个页面入口，顺序即答辩演示故事线。 */
export const NAV_ITEMS: readonly NavItem[] = [
  { path: '/overview', label: '联盟总览', caption: '区块高度 · 机构 · 知识统计', icon: LayoutDashboard },
  { path: '/governance', label: '知识治理', caption: '贡献入库 · 多方背书审核', icon: ClipboardCheck },
  { path: '/attack-lab', label: '投毒实验室', caption: '四类攻击 · 切片证据对比', icon: FlaskConical },
  { path: '/rag-compare', label: '三模式对比问答', caption: '传统 · 存证 · 可信同屏', icon: Columns3 },
  { path: '/audit', label: '审计与实验大屏', caption: '告警时间线 · 实验指标', icon: ScrollText },
];

export function findNavItem(pathname: string): NavItem | undefined {
  return NAV_ITEMS.find((item) => pathname === item.path || pathname.startsWith(`${item.path}/`));
}
