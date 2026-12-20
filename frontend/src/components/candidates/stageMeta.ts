import type { CandidateStatus } from '@/context/RecruitmentContext';

export interface StageMeta {
  readonly id: CandidateStatus;
  readonly label: string;
  readonly shortLabel: string;
  readonly badgeClass: string;
  readonly dotClass: string;
  readonly columnBgClass: string;
  readonly columnBorderClass: string;
}

export const PIPELINE_STAGE_LIST: readonly StageMeta[] = [
  {
    id: 'new',
    label: 'Screened / New',
    shortLabel: 'New',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    dotClass: 'bg-slate-400',
    columnBgClass: 'bg-slate-50/70',
    columnBorderClass: 'border-slate-200/80',
  },
  {
    id: 'shortlisted',
    label: 'Shortlisted',
    shortLabel: 'Shortlisted',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dotClass: 'bg-emerald-500',
    columnBgClass: 'bg-emerald-50/30',
    columnBorderClass: 'border-emerald-200/70',
  },
  {
    id: 'interview_scheduled',
    label: 'Interview Scheduled',
    shortLabel: 'Scheduled',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200',
    dotClass: 'bg-sky-500',
    columnBgClass: 'bg-sky-50/30',
    columnBorderClass: 'border-sky-200/70',
  },
  {
    id: 'interviewed',
    label: 'Interviewed',
    shortLabel: 'Interviewed',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
    dotClass: 'bg-violet-500',
    columnBgClass: 'bg-violet-50/30',
    columnBorderClass: 'border-violet-200/70',
  },
  {
    id: 'offered',
    label: 'Offered',
    shortLabel: 'Offered',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    dotClass: 'bg-indigo-600',
    columnBgClass: 'bg-indigo-50/30',
    columnBorderClass: 'border-indigo-200/70',
  },
  {
    id: 'rejected',
    label: 'Rejected',
    shortLabel: 'Rejected',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    dotClass: 'bg-rose-500',
    columnBgClass: 'bg-rose-50/30',
    columnBorderClass: 'border-rose-200/70',
  },
  {
    id: 'withdrawn',
    label: 'Withdrawn',
    shortLabel: 'Withdrawn',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    dotClass: 'bg-amber-500',
    columnBgClass: 'bg-amber-50/30',
    columnBorderClass: 'border-amber-200/70',
  },
];

export const KANBAN_STAGES: readonly StageMeta[] = PIPELINE_STAGE_LIST.filter(
  (s) => s.id !== 'withdrawn',
);

export const STAGE_META_MAP: Record<CandidateStatus, StageMeta> = Object.fromEntries(
  PIPELINE_STAGE_LIST.map((s) => [s.id, s]),
) as Record<CandidateStatus, StageMeta>;

export function getStageMeta(status?: string | null): StageMeta {
  if (status && status in STAGE_META_MAP) {
    return STAGE_META_MAP[status as CandidateStatus];
  }
  return STAGE_META_MAP.new;
}

export const REJECTION_REASONS: readonly string[] = [
  'Skills or stack mismatch',
  'Experience level mismatch',
  'Compensation expectations',
  'Role / location constraints',
  'Position filled',
  'Interview feedback / rubric score',
];
