import { z } from 'zod';

/**
 * Shared schemas and presets for the configurable 5-pillar evaluation rubric,
 * hard knockout gates, score explainability, and revision history.
 */

export const rubricWeightsSchema = z
  .object({
    technical: z.number().int().min(0).max(100),
    experience: z.number().int().min(0).max(100),
    architecture: z.number().int().min(0).max(100),
    leadership: z.number().int().min(0).max(100),
    education: z.number().int().min(0).max(100),
  })
  .refine(
    (w) => w.technical + w.experience + w.architecture + w.leadership + w.education === 100,
    { message: 'Rubric pillar weights must sum to exactly 100%.' },
  );

export type RubricWeights = z.infer<typeof rubricWeightsSchema>;

export const DEFAULT_RUBRIC_WEIGHTS: RubricWeights = {
  technical: 35,
  experience: 25,
  architecture: 15,
  leadership: 15,
  education: 10,
};

export interface RubricPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly weights: RubricWeights;
}

export const RUBRIC_PRESETS: readonly RubricPreset[] = [
  {
    id: 'balanced',
    name: 'Balanced',
    description: 'Default 5-pillar balance across technical depth, experience, and signals.',
    weights: { technical: 35, experience: 25, architecture: 15, leadership: 15, education: 10 },
  },
  {
    id: 'technical_heavy',
    name: 'Technical Heavy',
    description: 'Prioritizes hands-on stack match and architecture for IC engineering roles.',
    weights: { technical: 50, experience: 20, architecture: 15, leadership: 10, education: 5 },
  },
  {
    id: 'leadership_staff',
    name: 'Leadership / Staff',
    description: 'Emphasizes system design, ownership, mentorship, and domain seniority.',
    weights: { technical: 25, experience: 25, architecture: 20, leadership: 25, education: 5 },
  },
  {
    id: 'early_career',
    name: 'Early Career',
    description: 'Weights core skills and academic credentials higher than years of experience.',
    weights: { technical: 35, experience: 10, architecture: 15, leadership: 15, education: 25 },
  },
];

function cleanStringList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export const knockoutRulesSchema = z.object({
  min_experience_years: z.number().min(0).max(50).nullable().default(null),
  must_have_skills: z.array(z.string().max(80)).max(30).default([]).transform(cleanStringList),
  location_keywords: z.array(z.string().max(80)).max(20).default([]).transform(cleanStringList),
  min_match_score: z.number().min(0).max(100).nullable().default(null),
});

export type KnockoutRules = z.infer<typeof knockoutRulesSchema>;

export const DEFAULT_KNOCKOUT_RULES: KnockoutRules = {
  min_experience_years: null,
  must_have_skills: [],
  location_keywords: [],
  min_match_score: null,
};

export const rubricUpdateRequestSchema = z.object({
  weights: rubricWeightsSchema,
  knockout_rules: knockoutRulesSchema.default(DEFAULT_KNOCKOUT_RULES),
  note: z.string().trim().max(300).optional(),
});

export type RubricUpdateRequest = z.infer<typeof rubricUpdateRequestSchema>;

export const rubricPreviewRequestSchema = z.object({
  weights: rubricWeightsSchema,
  knockout_rules: knockoutRulesSchema.default(DEFAULT_KNOCKOUT_RULES),
});

export type RubricPreviewRequest = z.infer<typeof rubricPreviewRequestSchema>;

export interface KnockoutCheck {
  readonly rule: 'min_experience_years' | 'must_have_skills' | 'location_keywords' | 'min_match_score';
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface KnockoutEvaluation {
  readonly status: 'passed' | 'flagged';
  readonly passed: boolean;
  readonly checks: readonly KnockoutCheck[];
  readonly failed_reasons: readonly string[];
}

export interface SkillEvidenceSnippet {
  readonly skill: string;
  readonly matched_term: string;
  readonly excerpt: string;
  readonly char_start: number;
  readonly char_end: number;
}

export interface RubricRevision {
  readonly version: number;
  readonly at: string;
  readonly actor: string;
  readonly weights: RubricWeights;
  readonly knockout_rules: KnockoutRules;
  readonly note: string | null;
}

export const MAX_RUBRIC_HISTORY = 20;

/** Safely parse stored rubric weights, falling back to the balanced default. */
export function parseStoredRubricWeights(raw: unknown): RubricWeights {
  const parsed = rubricWeightsSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...DEFAULT_RUBRIC_WEIGHTS };
}

/** Safely parse stored knockout rules, falling back to empty rules. */
export function parseStoredKnockoutRules(raw: unknown): KnockoutRules {
  const parsed = knockoutRulesSchema.safeParse(raw);
  return parsed.success
    ? parsed.data
    : {
        min_experience_years: null,
        must_have_skills: [],
        location_keywords: [],
        min_match_score: null,
      };
}

/** Safely parse stored rubric revision history entries. */
export function parseStoredRubricHistory(raw: unknown): RubricRevision[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: RubricRevision[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const version = Number(rec['version']);
    const at = typeof rec['at'] === 'string' ? rec['at'] : null;
    if (!Number.isFinite(version) || !at) {
      continue;
    }
    entries.push({
      version: Math.trunc(version),
      at,
      actor: typeof rec['actor'] === 'string' && rec['actor'] ? rec['actor'] : 'recruiter',
      weights: parseStoredRubricWeights(rec['weights']),
      knockout_rules: parseStoredKnockoutRules(rec['knockout_rules']),
      note: typeof rec['note'] === 'string' && rec['note'].trim() ? rec['note'].trim() : null,
    });
  }
  return entries.slice(0, MAX_RUBRIC_HISTORY);
}
