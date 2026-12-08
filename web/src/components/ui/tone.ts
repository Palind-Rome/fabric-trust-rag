import type { Tone } from '../../context/connection';

/** 状态色调到 Tailwind 类名的映射，供徽章、提示条等复用。 */
export const TONE_STYLES: Readonly<Record<Tone, { pill: string; dot: string; banner: string }>> = {
  ok: {
    pill: 'border-brand-100 bg-brand-50 text-brand-700',
    dot: 'bg-brand-500',
    banner: 'border-brand-100 bg-brand-50 text-brand-700',
  },
  info: {
    pill: 'border-info-200 bg-info-50 text-info-700',
    dot: 'bg-info-500',
    banner: 'border-info-200 bg-info-50 text-info-700',
  },
  warn: {
    pill: 'border-warn-200 bg-warn-50 text-warn-700',
    dot: 'bg-warn-500',
    banner: 'border-warn-200 bg-warn-50 text-warn-700',
  },
  alert: {
    pill: 'border-alert-200 bg-alert-50 text-alert-700',
    dot: 'bg-alert-500',
    banner: 'border-alert-200 bg-alert-50 text-alert-700',
  },
  neutral: {
    pill: 'border-line bg-surface text-muted',
    dot: 'bg-night-300',
    banner: 'border-line bg-canvas text-muted',
  },
};

export const ORG_DOT_CLASS = { org1: 'bg-org1', org2: 'bg-org2', org3: 'bg-org3' } as const;
