import { z } from 'zod';

import { optionalString, pydanticInt } from './common.js';

/**
 * Port of the inline models in `app/api/routes_evaluate.py`.
 *
 * `tech_score`/`comm_score` are required integers constrained to 1..5. Pydantic
 * coerces `"3"`/`3.0`/`true` to an integer and rejects `3.5` with
 * `int_from_float`; `pydanticInt` does the same before applying the range.
 */
export const candidateEvaluationRequestSchema = z.object({
  candidate_id: z.string(),
  job_id: optionalString(),
  session_id: optionalString(),
  tech_score: pydanticInt({ ge: 1, le: 5 }),
  comm_score: pydanticInt({ ge: 1, le: 5 }),
  notes: optionalString(''),
  status: optionalString(),
});

export const atsExportRequestSchema = z.object({
  format: z.string().default('json'),
  session_id: optionalString(),
});

export const CANDIDATE_PIPELINE_STAGES = [
  'new',
  'shortlisted',
  'interview_scheduled',
  'interviewed',
  'offered',
  'rejected',
  'withdrawn',
] as const;

export type CandidatePipelineStage = (typeof CANDIDATE_PIPELINE_STAGES)[number];

const pipelineStageSchema = z
  .string()
  .trim()
  .transform((value) => value.toLowerCase())
  .pipe(z.enum(CANDIDATE_PIPELINE_STAGES));

export const candidateStatusRequestSchema = z.object({
  status: pipelineStageSchema,
  session_id: optionalString(),
  actor: optionalString('human_recruiter'),
  reason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(2000).optional(),
});

export const bulkCandidateStatusRequestSchema = z.object({
  candidate_ids: z.array(z.string().trim().min(1)).min(1).max(100),
  status: pipelineStageSchema,
  session_id: optionalString(),
  actor: optionalString('human_recruiter'),
  reason: z.string().trim().max(500).optional(),
});

export const candidateNoteRequestSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  session_id: optionalString(),
  author: z.string().trim().max(120).optional(),
});

export type CandidateEvaluationRequest = z.infer<typeof candidateEvaluationRequestSchema>;
export type ATSExportRequest = z.infer<typeof atsExportRequestSchema>;
export type CandidateStatusRequest = z.infer<typeof candidateStatusRequestSchema>;
export type BulkCandidateStatusRequest = z.infer<typeof bulkCandidateStatusRequestSchema>;
export type CandidateNoteRequest = z.infer<typeof candidateNoteRequestSchema>;

/**
 * Ad-hoc response shapes (the Python routes do not declare `response_model`).
 * Kept as types only; Phase 15 route handlers can refine them if needed.
 */
export interface CandidateEvaluationSavedResponse {
  readonly status: 'success';
  readonly message: string;
  readonly evaluation: Record<string, unknown>;
}

export interface CandidateEvaluationResponse {
  readonly candidate_id: string;
  readonly user_id: string;
  readonly tech_score: number;
  readonly comm_score: number;
  readonly notes: string;
  readonly status: string | null;
  readonly updated_at?: string | null;
}

export interface ATSExportResponse {
  readonly status: 'success';
  readonly format: string;
  readonly export_timestamp: string;
  readonly evaluations_count: number;
  readonly evaluations: Record<string, unknown>;
}

export interface CandidateStatusResponse {
  readonly status: 'success';
  readonly candidate_id: string;
  readonly candidate_status: string;
  readonly new_status: string;
}
