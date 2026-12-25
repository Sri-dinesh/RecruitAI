import { z } from 'zod';

/**
 * Shared schemas for Shareable Hiring Manager Review Links (`/review/[jobId]?k=token`).
 */

export const MAX_REVIEW_LINKS_PER_JOB = 20;
export const MAX_HM_FEEDBACK_PER_CANDIDATE = 50;
export const MAX_CANDIDATES_PER_REVIEW_LINK = 50;

export const HM_DECISIONS = ['approve', 'hold', 'reject'] as const;
export const hmDecisionSchema = z.enum(HM_DECISIONS);
export type HmDecision = z.infer<typeof hmDecisionSchema>;

const uuidSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Invalid UUID format.');

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export const createReviewLinkSchema = z.object({
  label: z.string().trim().min(1, 'Link label is required.').max(80),
  candidate_ids: z
    .array(uuidSchema)
    .min(1, 'Select at least one candidate to share.')
    .max(MAX_CANDIDATES_PER_REVIEW_LINK)
    .transform(dedupeStrings),
  expires_in_hours: z.number().int().min(1).max(720).default(168),
  blind_mode: z.boolean().default(false),
  show_scores: z.boolean().default(true),
});

export type CreateReviewLinkInput = z.infer<typeof createReviewLinkSchema>;

export const submitHmFeedbackSchema = z.object({
  token: z.string().trim().min(1).max(128),
  candidate_id: uuidSchema,
  reviewer_name: z.string().trim().min(1, 'Your name is required.').max(80),
  reviewer_email: z.string().trim().email('Please provide a valid email address.').max(180),
  decision: hmDecisionSchema,
  comment: z.string().trim().max(1000).optional(),
});

export type SubmitHmFeedbackInput = z.infer<typeof submitHmFeedbackSchema>;

export interface StoredReviewLink {
  readonly id: string;
  readonly label: string;
  readonly token_hash: string;
  readonly token_hint: string;
  readonly candidate_ids: readonly string[];
  readonly blind_mode: boolean;
  readonly show_scores: boolean;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly created_at: string;
  readonly created_by: string;
}

export interface HiringManagerFeedback {
  readonly id: string;
  readonly review_link_id: string;
  readonly link_label: string;
  readonly reviewer_name: string;
  readonly reviewer_email: string;
  readonly decision: HmDecision;
  readonly comment: string;
  readonly submitted_at: string;
  readonly updated_at: string;
}

export function parseStoredReviewLinks(raw: unknown): StoredReviewLink[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const links: StoredReviewLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    const tokenHash = typeof rec['token_hash'] === 'string' ? rec['token_hash'] : '';
    const expiresAt = typeof rec['expires_at'] === 'string' ? rec['expires_at'] : '';
    const createdAt = typeof rec['created_at'] === 'string' ? rec['created_at'] : '';
    if (!id || !tokenHash || !expiresAt || !createdAt) {
      continue;
    }
    const candidateIds = Array.isArray(rec['candidate_ids'])
      ? rec['candidate_ids'].filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    links.push({
      id,
      label:
        typeof rec['label'] === 'string' && rec['label'].trim()
          ? rec['label'].trim()
          : 'Shortlist Review',
      token_hash: tokenHash,
      token_hint: typeof rec['token_hint'] === 'string' ? rec['token_hint'] : '',
      candidate_ids: candidateIds,
      blind_mode: rec['blind_mode'] === true,
      show_scores: rec['show_scores'] !== false,
      expires_at: expiresAt,
      revoked_at: typeof rec['revoked_at'] === 'string' ? rec['revoked_at'] : null,
      created_at: createdAt,
      created_by: typeof rec['created_by'] === 'string' ? rec['created_by'] : '',
    });
  }
  return links.slice(0, MAX_REVIEW_LINKS_PER_JOB);
}

export function parseStoredHmFeedback(raw: unknown): HiringManagerFeedback[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: HiringManagerFeedback[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec['id'] === 'string' ? rec['id'] : '';
    const linkId = typeof rec['review_link_id'] === 'string' ? rec['review_link_id'] : '';
    const decisionRaw = rec['decision'];
    const decision =
      decisionRaw === 'approve' || decisionRaw === 'hold' || decisionRaw === 'reject'
        ? decisionRaw
        : null;
    const submittedAt = typeof rec['submitted_at'] === 'string' ? rec['submitted_at'] : '';
    if (!id || !linkId || !decision || !submittedAt) {
      continue;
    }
    out.push({
      id,
      review_link_id: linkId,
      link_label: typeof rec['link_label'] === 'string' ? rec['link_label'] : 'Shortlist Review',
      reviewer_name: typeof rec['reviewer_name'] === 'string' ? rec['reviewer_name'] : 'Reviewer',
      reviewer_email: typeof rec['reviewer_email'] === 'string' ? rec['reviewer_email'] : '',
      decision,
      comment: typeof rec['comment'] === 'string' ? rec['comment'] : '',
      submitted_at: submittedAt,
      updated_at: typeof rec['updated_at'] === 'string' ? rec['updated_at'] : submittedAt,
    });
  }
  return out.slice(0, MAX_HM_FEEDBACK_PER_CANDIDATE);
}
