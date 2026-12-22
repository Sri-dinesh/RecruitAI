import { z } from 'zod';

import { isSafeHttpUrl, optionalString, pydanticInt } from './common.js';

export const INTERVIEW_MODES = ['phone', 'video', 'onsite'] as const;
export type InterviewMode = (typeof INTERVIEW_MODES)[number];

export const INTERVIEW_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show'] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

export const PREP_QUESTION_CATEGORIES = [
  'technical',
  'gap_probe',
  'behavioral',
  'red_flag',
] as const;

export const interviewPrepQuestionSchema = z.object({
  category: z.enum(PREP_QUESTION_CATEGORIES),
  question: z.string().trim().min(1),
  rationale: z.string().trim().min(1),
  strong_signal: z.string().trim().min(1),
  weak_signal: z.string().trim().min(1),
});

export const interviewPrepPhaseSchema = z.object({
  phase: z.string().trim().min(1),
  minutes: z.number().int().min(1).max(240),
  goal: z.string().trim().min(1),
});

export const interviewPrepKitSchema = z.object({
  summary: z.string().trim().min(1),
  round_title: z.string().trim().min(1),
  duration_minutes: z.number().int().min(15).max(240),
  focus_areas: z.array(z.string().trim().min(1)).min(1).max(6),
  time_allocation: z.array(interviewPrepPhaseSchema).min(1).max(8),
  questions: z.array(interviewPrepQuestionSchema).min(1).max(10),
  generated_with: z.enum(['llm', 'fallback']),
  generated_at: z.string(),
});

export type InterviewPrepKit = z.infer<typeof interviewPrepKitSchema>;

export const createInterviewSchema = z.object({
  candidate_id: z.string().trim().min(1),
  session_id: optionalString(),
  scheduled_at: z.string().trim().min(1),
  duration_minutes: pydanticInt({ ge: 15, le: 240 }).default(45),
  mode: z.enum(INTERVIEW_MODES).default('video'),
  round_title: z.string().trim().min(1).max(160).default('Technical Interview'),
  meeting_link: z
    .string()
    .trim()
    .max(1000)
    .refine((v) => v === '' || isSafeHttpUrl(v), {
      message: 'Meeting link must start with http:// or https://.',
    })
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v)),
  notes: z.string().trim().max(2000).optional(),
  generate_prep_kit: z.boolean().optional(),
  send_calendar_invite: z.boolean().optional(),
});

export const updateInterviewSchema = z.object({
  scheduled_at: z.string().trim().min(1).optional(),
  duration_minutes: pydanticInt({ ge: 15, le: 240 }).optional(),
  mode: z.enum(INTERVIEW_MODES).optional(),
  round_title: z.string().trim().min(1).max(160).optional(),
  meeting_link: z
    .string()
    .trim()
    .max(1000)
    .refine((v) => v === '' || isSafeHttpUrl(v), {
      message: 'Meeting link must start with http:// or https://.',
    })
    .nullable()
    .optional()
    .transform((v) => (v === '' ? null : v)),
  notes: z.string().trim().max(2000).optional(),
  status: z.enum(INTERVIEW_STATUSES).optional(),
});

export const generatePrepKitSchema = z.object({
  candidate_id: z.string().trim().min(1),
  session_id: optionalString(),
  round_title: z.string().trim().min(1).max(160).default('Technical Interview'),
  duration_minutes: pydanticInt({ ge: 15, le: 240 }).default(45),
});

export const sendInterviewInviteSchema = z.object({
  recipient_email: z.string().trim().email().optional(),
  subject: z.string().trim().max(200).optional(),
  message: z.string().trim().max(4000).optional(),
  include_prep_summary: z.boolean().optional(),
});

export const listInterviewsQuerySchema = z.object({
  session_id: optionalString(),
  candidate_id: optionalString(),
});

export type CreateInterviewRequest = z.infer<typeof createInterviewSchema>;
export type UpdateInterviewRequest = z.infer<typeof updateInterviewSchema>;
export type GeneratePrepKitRequest = z.infer<typeof generatePrepKitSchema>;
export type SendInterviewInviteRequest = z.infer<typeof sendInterviewInviteSchema>;
export type ListInterviewsQuery = z.infer<typeof listInterviewsQuerySchema>;

export const MAX_SCORECARDS_PER_INTERVIEW = 25;

export const SCORECARD_DECISIONS = [
  'strong_hire',
  'hire',
  'no_hire',
  'strong_no_hire',
] as const;
export type ScorecardDecision = (typeof SCORECARD_DECISIONS)[number];

export const SCORECARD_COMPETENCIES = [
  'technical_depth',
  'problem_solving',
  'architecture',
  'communication',
  'culture_collaboration',
] as const;
export type ScorecardCompetency = (typeof SCORECARD_COMPETENCIES)[number];

export const scorecardRatingsSchema = z.object({
  technical_depth: z.number().int().min(1).max(5),
  problem_solving: z.number().int().min(1).max(5),
  architecture: z.number().int().min(1).max(5),
  communication: z.number().int().min(1).max(5),
  culture_collaboration: z.number().int().min(1).max(5),
});
export type ScorecardRatings = z.infer<typeof scorecardRatingsSchema>;

function cleanTagList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export const interviewScorecardInputSchema = z.object({
  interviewer_name: z.string().trim().min(1, 'Interviewer name is required.').max(80),
  interviewer_email: z.string().trim().email('Valid interviewer email is required.').max(180),
  decision: z.enum(SCORECARD_DECISIONS),
  ratings: scorecardRatingsSchema,
  strengths: z.array(z.string().max(160)).max(8).default([]).transform(cleanTagList),
  concerns: z.array(z.string().max(160)).max(8).default([]).transform(cleanTagList),
  summary: z.string().trim().min(1, 'Please provide a brief justification summary.').max(1500),
});
export type InterviewScorecardInput = z.infer<typeof interviewScorecardInputSchema>;

export interface InterviewScorecard {
  readonly id: string;
  readonly interviewer_name: string;
  readonly interviewer_email: string;
  readonly decision: ScorecardDecision;
  readonly ratings: ScorecardRatings;
  readonly strengths: readonly string[];
  readonly concerns: readonly string[];
  readonly summary: string;
  readonly submitted_at: string;
  readonly updated_at: string;
}

export interface ScorecardCalibrationSummary {
  readonly count: number;
  readonly avg_overall: number;
  readonly avg_decision_score: number;
  readonly avg_by_competency: Readonly<Record<ScorecardCompetency, number>>;
  readonly decision_counts: Readonly<Record<ScorecardDecision, number>>;
  readonly consensus_label:
    | 'Pending'
    | 'Strong Hire'
    | 'Hire'
    | 'Split Panel'
    | 'No Hire'
    | 'Strong No Hire';
  readonly disagreement_detected: boolean;
  readonly disagreement_reasons: readonly string[];
}

export function parseStoredScorecards(raw: unknown): InterviewScorecard[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: InterviewScorecard[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    const decision = rec['decision'];
    const validDecision =
      decision === 'strong_hire' ||
      decision === 'hire' ||
      decision === 'no_hire' ||
      decision === 'strong_no_hire'
        ? decision
        : null;
    const ratingsParsed = scorecardRatingsSchema.safeParse(rec['ratings']);
    const submittedAt = typeof rec['submitted_at'] === 'string' ? rec['submitted_at'] : '';
    if (!id || !validDecision || !ratingsParsed.success || !submittedAt) continue;

    result.push({
      id,
      interviewer_name:
        typeof rec['interviewer_name'] === 'string' && rec['interviewer_name'].trim()
          ? rec['interviewer_name'].trim()
          : 'Interviewer',
      interviewer_email:
        typeof rec['interviewer_email'] === 'string' ? rec['interviewer_email'].trim() : '',
      decision: validDecision,
      ratings: ratingsParsed.data,
      strengths: Array.isArray(rec['strengths'])
        ? rec['strengths'].filter((s): s is string => typeof s === 'string')
        : [],
      concerns: Array.isArray(rec['concerns'])
        ? rec['concerns'].filter((s): s is string => typeof s === 'string')
        : [],
      summary: typeof rec['summary'] === 'string' ? rec['summary'] : '',
      submitted_at: submittedAt,
      updated_at: typeof rec['updated_at'] === 'string' ? rec['updated_at'] : submittedAt,
    });
  }
  return result.slice(0, MAX_SCORECARDS_PER_INTERVIEW);
}
