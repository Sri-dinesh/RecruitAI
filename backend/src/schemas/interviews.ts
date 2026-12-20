import { z } from 'zod';

import { optionalString, pydanticInt } from './common.js';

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
  meeting_link: optionalString(),
  notes: z.string().trim().max(2000).optional(),
  generate_prep_kit: z.boolean().optional(),
  send_calendar_invite: z.boolean().optional(),
});

export const updateInterviewSchema = z.object({
  scheduled_at: z.string().trim().min(1).optional(),
  duration_minutes: pydanticInt({ ge: 15, le: 240 }).optional(),
  mode: z.enum(INTERVIEW_MODES).optional(),
  round_title: z.string().trim().min(1).max(160).optional(),
  meeting_link: z.string().trim().max(1000).nullable().optional(),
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
