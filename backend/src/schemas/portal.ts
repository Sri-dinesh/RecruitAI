import { z } from 'zod';

import { isSafeHttpUrl } from './common.js';

/**
 * Shared schemas for the Public Job Application Portal (`/apply/[jobId]?k=token`).
 */

export const MAX_PORTAL_QUESTIONS = 10;
export const MAX_PUBLIC_RESUME_SIZE_BYTES = 10 * 1024 * 1024;

export const screeningQuestionTypeSchema = z.enum(['text', 'yes_no', 'number']);
export type ScreeningQuestionType = z.infer<typeof screeningQuestionTypeSchema>;

export const screeningQuestionSchema = z.object({
  id: z.string().trim().min(1).max(64),
  prompt: z.string().trim().min(1).max(200),
  type: screeningQuestionTypeSchema.default('text'),
  required: z.boolean().default(false),
});

export type ScreeningQuestion = z.infer<typeof screeningQuestionSchema>;

export const portalConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  headline: z.string().trim().max(160).optional(),
  send_confirmation_email: z.boolean().default(true),
  custom_questions: z.array(screeningQuestionSchema).max(MAX_PORTAL_QUESTIONS).default([]),
});

export type PortalConfigUpdate = z.infer<typeof portalConfigUpdateSchema>;

export interface StoredPortalConfig {
  readonly enabled: boolean;
  readonly token: string | null;
  readonly headline: string | null;
  readonly send_confirmation_email: boolean;
  readonly custom_questions: readonly ScreeningQuestion[];
  readonly updated_at: string | null;
}

export interface ScreeningAnswer {
  readonly question_id: string;
  readonly prompt: string;
  readonly type: ScreeningQuestionType;
  readonly answer: string;
}

export const publicApplicationFormSchema = z.object({
  token: z.string().trim().min(1).max(128).optional(),
  name: z.string().trim().min(1, 'Full name is required.').max(120),
  email: z.string().trim().email('Please provide a valid email address.').max(180),
  phone: z.string().trim().max(40).optional(),
  location: z.string().trim().max(120).optional(),
  linkedin_url: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || isSafeHttpUrl(v), {
      message: 'LinkedIn/portfolio URL must start with http:// or https://.',
    })
    .optional(),
  answers_json: z.string().max(16_000).optional(),
  consent: z.preprocess(
    (value) => {
      if (value === true || value === 'true' || value === '1' || value === 'on') {
        return true;
      }
      return false;
    },
    z.literal(true, {
      message: 'Explicit privacy & AI screening consent is required to apply.',
    }),
  ),
  /** Hidden anti-spam honeypot; real applicants leave this empty. */
  website: z.string().max(500).optional(),
});

export type PublicApplicationForm = z.infer<typeof publicApplicationFormSchema>;

/** Safely parse persisted `jd_structured.public_portal` configuration. */
export function parseStoredPortalConfig(raw: unknown): StoredPortalConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: false,
      token: null,
      headline: null,
      send_confirmation_email: true,
      custom_questions: [],
      updated_at: null,
    };
  }
  const rec = raw as Record<string, unknown>;
  const rawQuestions = Array.isArray(rec['custom_questions']) ? rec['custom_questions'] : [];
  const questions: ScreeningQuestion[] = [];
  for (const item of rawQuestions) {
    const parsed = screeningQuestionSchema.safeParse(item);
    if (parsed.success && questions.length < MAX_PORTAL_QUESTIONS) {
      questions.push(parsed.data);
    }
  }
  return {
    enabled: rec['enabled'] === true,
    token: typeof rec['token'] === 'string' && rec['token'].trim() ? rec['token'].trim() : null,
    headline:
      typeof rec['headline'] === 'string' && rec['headline'].trim() ? rec['headline'].trim() : null,
    send_confirmation_email: rec['send_confirmation_email'] !== false,
    custom_questions: questions,
    updated_at: typeof rec['updated_at'] === 'string' ? rec['updated_at'] : null,
  };
}
