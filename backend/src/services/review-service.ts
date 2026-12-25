import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import type { AppConfig } from '../config/index.js';
import {
  createWorkspaceQueryStore,
  type DbRow,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import { jobDescriptionSchema } from '../schemas/jd.js';
import {
  MAX_HM_FEEDBACK_PER_CANDIDATE,
  MAX_REVIEW_LINKS_PER_JOB,
  parseStoredHmFeedback,
  parseStoredReviewLinks,
  type CreateReviewLinkInput,
  type HiringManagerFeedback,
  type StoredReviewLink,
  type SubmitHmFeedbackInput,
} from '../schemas/review.js';
import { HttpError } from '../types/errors.js';
import { redactPiiForEmbedding } from './redaction.js';
import { asJsonObject } from './session-service.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ReviewServiceOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly now?: () => Date;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token.trim(), 'utf8').digest('hex');
}

function verifyTokenHash(providedToken: string | undefined, expectedHash: string): boolean {
  if (!providedToken || !expectedHash) {
    return false;
  }
  const actualBuf = Buffer.from(hashToken(providedToken), 'utf8');
  const expectedBuf = Buffer.from(expectedHash, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

function linkStatus(link: StoredReviewLink, nowMs: number): 'active' | 'expired' | 'revoked' {
  if (link.revoked_at) {
    return 'revoked';
  }
  if (new Date(link.expires_at).getTime() <= nowMs) {
    return 'expired';
  }
  return 'active';
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function summarizeConsensus(entries: readonly HiringManagerFeedback[]): {
  approve: number;
  hold: number;
  reject: number;
  total: number;
} {
  let approve = 0;
  let hold = 0;
  let reject = 0;
  for (const entry of entries) {
    if (entry.decision === 'approve') approve += 1;
    else if (entry.decision === 'hold') hold += 1;
    else if (entry.decision === 'reject') reject += 1;
  }
  return { approve, hold, reject, total: entries.length };
}

function sanitizeReviewerForPublic(entry: HiringManagerFeedback): DbRow {
  return {
    id: entry.id,
    reviewer_name: entry.reviewer_name,
    decision: entry.decision,
    comment: entry.comment,
    updated_at: entry.updated_at,
  };
}

function redactList(items: readonly string[], candidateName: string): string[] {
  return items.map((item) => redactPiiForEmbedding(item, candidateName));
}

export class ReviewService {
  private readonly config: AppConfig | undefined;
  private store: WorkspaceQueryStore | undefined;
  private readonly now: () => Date;

  constructor(options: ReviewServiceOptions = {}) {
    this.config = options.config;
    this.store = options.queryStore;
    this.now = options.now ?? (() => new Date());
  }

  private getStore(): WorkspaceQueryStore {
    this.store ??= createWorkspaceQueryStore(
      this.config === undefined ? {} : { config: this.config },
    );
    return this.store;
  }

  private async resolveOwnedSessionJob(
    userId: string,
    sessionId: string,
  ): Promise<{
    jobId: string;
    jdRaw: Record<string, unknown>;
    role: string;
    links: StoredReviewLink[];
  }> {
    const store = this.getStore();
    const session = await store.getSession(userId, sessionId);
    if (!session) {
      throw new HttpError(404, 'Campaign session not found.');
    }
    const jobId = session['job_id'];
    if (typeof jobId !== 'string' || !jobId) {
      throw new HttpError(404, 'No job requisition is configured for this session yet.');
    }
    const jobRow = await store.getJobStructured(userId, jobId);
    if (!jobRow) {
      throw new HttpError(404, 'Job requisition not found.');
    }
    const jdRaw = asJsonObject(jobRow['jd_structured']);
    const jd = jobDescriptionSchema.parse(jdRaw);
    const links = parseStoredReviewLinks(jdRaw['review_links']);
    return { jobId, jdRaw, role: jd.role, links };
  }

  private async collectFeedbackCounts(
    userId: string,
    links: readonly StoredReviewLink[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (links.length === 0) {
      return counts;
    }
    const store = this.getStore();
    const candidates = await store.listCandidates(userId);
    for (const row of candidates) {
      const meta = asJsonObject(row['metadata']);
      const feedback = parseStoredHmFeedback(meta['hm_feedback']);
      for (const entry of feedback) {
        counts.set(entry.review_link_id, (counts.get(entry.review_link_id) ?? 0) + 1);
      }
    }
    return counts;
  }

  private formatLinkForOwner(link: StoredReviewLink, nowMs: number, feedbackCount: number): DbRow {
    return {
      id: link.id,
      label: link.label,
      token_hint: link.token_hint,
      candidate_ids: link.candidate_ids,
      candidate_count: link.candidate_ids.length,
      feedback_count: feedbackCount,
      blind_mode: link.blind_mode,
      show_scores: link.show_scores,
      status: linkStatus(link, nowMs),
      expires_at: link.expires_at,
      revoked_at: link.revoked_at,
      created_at: link.created_at,
    };
  }

  async listReviewLinks(userId: string, sessionId: string): Promise<DbRow> {
    const { jobId, role, links } = await this.resolveOwnedSessionJob(userId, sessionId);
    const counts = await this.collectFeedbackCounts(userId, links);
    const nowMs = this.now().getTime();
    return {
      session_id: sessionId,
      job_id: jobId,
      role,
      links: links.map((link) => this.formatLinkForOwner(link, nowMs, counts.get(link.id) ?? 0)),
    };
  }

  async createReviewLink(
    userId: string,
    sessionId: string,
    input: CreateReviewLinkInput,
  ): Promise<DbRow> {
    const store = this.getStore();
    const { jobId, jdRaw, role, links } = await this.resolveOwnedSessionJob(userId, sessionId);
    const now = this.now();
    const nowMs = now.getTime();

    // Confirm every requested candidate belongs to this tenant.
    const ownedCandidates = await store.listCandidates(userId);
    const ownedSet = new Set(
      ownedCandidates
        .map((c) => c['id'])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.toLowerCase()),
    );
    const canonicalIds: string[] = [];
    for (const candidateId of input.candidate_ids) {
      if (!ownedSet.has(candidateId.toLowerCase())) {
        throw new HttpError(400, `Candidate '${candidateId}' was not found in your workspace.`);
      }
      const match = ownedCandidates.find(
        (c) => typeof c['id'] === 'string' && c['id'].toLowerCase() === candidateId.toLowerCase(),
      );
      if (match && typeof match['id'] === 'string') {
        canonicalIds.push(match['id']);
      }
    }

    // Keep active links first; prune oldest expired/revoked links if over the cap.
    const activeLinks = links.filter((l) => linkStatus(l, nowMs) === 'active');
    if (activeLinks.length >= MAX_REVIEW_LINKS_PER_JOB) {
      throw new HttpError(
        400,
        `Maximum of ${MAX_REVIEW_LINKS_PER_JOB} active review links reached. Revoke an existing link first.`,
      );
    }

    const token = randomBytes(16).toString('base64url');
    const newLink: StoredReviewLink = {
      id: randomUUID(),
      label: input.label,
      token_hash: hashToken(token),
      token_hint: token.slice(-4),
      candidate_ids: canonicalIds,
      blind_mode: input.blind_mode,
      show_scores: input.show_scores,
      expires_at: new Date(nowMs + input.expires_in_hours * 3600 * 1000).toISOString(),
      revoked_at: null,
      created_at: now.toISOString(),
      created_by: userId,
    };

    const activeExisting = links.filter((l) => linkStatus(l, nowMs) === 'active');
    const inactiveExisting = links.filter((l) => linkStatus(l, nowMs) !== 'active');
    const nextLinks = [newLink, ...activeExisting, ...inactiveExisting].slice(
      0,
      MAX_REVIEW_LINKS_PER_JOB,
    );
    await store.updateJobStructured(userId, jobId, {
      ...jdRaw,
      review_links: nextLinks,
    });

    return {
      ...this.formatLinkForOwner(newLink, nowMs, 0),
      job_id: jobId,
      role,
      // Returned once on creation; never stored in plaintext.
      token,
      review_path: `/review/${jobId}?k=${encodeURIComponent(token)}`,
    };
  }

  async revokeReviewLink(userId: string, sessionId: string, linkId: string): Promise<DbRow> {
    const store = this.getStore();
    const { jobId, jdRaw, links } = await this.resolveOwnedSessionJob(userId, sessionId);
    const index = links.findIndex((l) => l.id === linkId);
    if (index === -1) {
      throw new HttpError(404, 'Review link not found.');
    }
    const revokedAt = this.now().toISOString();
    const nextLinks = links.map((l) =>
      l.id === linkId ? { ...l, revoked_at: l.revoked_at ?? revokedAt } : l,
    );
    await store.updateJobStructured(userId, jobId, {
      ...jdRaw,
      review_links: nextLinks,
    });
    return {
      status: 'revoked',
      id: linkId,
      revoked_at: nextLinks[index]?.revoked_at ?? revokedAt,
    };
  }

  private async resolvePublicReviewLink(
    jobId: string,
    providedToken: string | undefined,
  ): Promise<{
    jobId: string;
    ownerUserId: string;
    jd: ReturnType<typeof jobDescriptionSchema.parse>;
    link: StoredReviewLink;
  }> {
    if (!UUID_RE.test(jobId)) {
      throw new HttpError(404, 'Review link not found.');
    }
    if (!providedToken || !providedToken.trim()) {
      throw new HttpError(403, 'A valid review token is required.');
    }
    const store = this.getStore();
    const jobRow = await store.getPublicJobById(jobId);
    if (!jobRow) {
      throw new HttpError(404, 'Review link not found.');
    }
    const ownerUserId = jobRow['user_id'];
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      throw new HttpError(404, 'Review link not found.');
    }
    const jdRaw = asJsonObject(jobRow['jd_structured']);
    const links = parseStoredReviewLinks(jdRaw['review_links']);
    const matched = links.find((link) => verifyTokenHash(providedToken, link.token_hash));
    if (!matched) {
      throw new HttpError(403, 'This review link is invalid.');
    }
    const status = linkStatus(matched, this.now().getTime());
    if (status === 'revoked') {
      throw new HttpError(410, 'This review link has been revoked by the recruiter.');
    }
    if (status === 'expired') {
      throw new HttpError(410, 'This review link has expired.');
    }
    const jd = jobDescriptionSchema.parse(jdRaw);
    return { jobId, ownerUserId, jd, link: matched };
  }

  async getPublicReview(jobId: string, providedToken: string | undefined): Promise<DbRow> {
    const { ownerUserId, jd, link } = await this.resolvePublicReviewLink(jobId, providedToken);
    const store = this.getStore();
    const candidateRows = await store.listCandidates(ownerUserId);
    const applications = await store.listApplications(ownerUserId);

    const rowById = new Map<string, DbRow>();
    for (const row of candidateRows) {
      if (typeof row['id'] === 'string') {
        rowById.set(row['id'].toLowerCase(), row);
      }
    }
    const appByCandidateId = new Map<string, DbRow>();
    for (const app of applications) {
      if (app['job_id'] === jobId && typeof app['candidate_id'] === 'string') {
        appByCandidateId.set(app['candidate_id'].toLowerCase(), app);
      }
    }

    const candidates: DbRow[] = [];
    for (const targetId of link.candidate_ids) {
      const row = rowById.get(targetId.toLowerCase());
      if (!row) {
        continue;
      }
      const candidateId = String(row['id']);
      const meta = asJsonObject(row['metadata']);
      const app = appByCandidateId.get(candidateId.toLowerCase());
      const reasoning = asJsonObject(app?.['match_reasoning']);

      const realName = typeof row['full_name'] === 'string' ? row['full_name'] : 'Candidate';
      const displayName = link.blind_mode
        ? `Candidate #${candidateId.slice(0, 4).toUpperCase()}`
        : realName;

      const rawSummary = String(reasoning['summary'] ?? meta['summary'] ?? '');
      const rawHeadline = typeof meta['headline'] === 'string' ? meta['headline'] : '';
      const rawEvidence = Array.isArray(reasoning['skill_evidence'])
        ? reasoning['skill_evidence']
        : Array.isArray(meta['skill_evidence'])
          ? meta['skill_evidence']
          : [];
      const sanitizedEvidence = rawEvidence
        .filter(
          (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
        )
        .map((item) => {
          const excerpt = typeof item['excerpt'] === 'string' ? item['excerpt'] : '';
          return {
            skill: typeof item['skill'] === 'string' ? item['skill'] : '',
            matched_term: typeof item['matched_term'] === 'string' ? item['matched_term'] : '',
            excerpt: link.blind_mode ? redactPiiForEmbedding(excerpt, realName) : excerpt,
          };
        });

      const rawAnswers = Array.isArray(reasoning['screening_answers'])
        ? reasoning['screening_answers']
        : Array.isArray(meta['screening_answers'])
          ? meta['screening_answers']
          : [];
      const screeningAnswers = rawAnswers
        .filter(
          (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
        )
        .map((item) => {
          const answer = typeof item['answer'] === 'string' ? item['answer'] : '';
          return {
            question_id: typeof item['question_id'] === 'string' ? item['question_id'] : '',
            prompt: typeof item['prompt'] === 'string' ? item['prompt'] : '',
            answer: link.blind_mode ? redactPiiForEmbedding(answer, realName) : answer,
          };
        });

      const allFeedback = parseStoredHmFeedback(meta['hm_feedback']);
      const linkFeedback = allFeedback.filter((f) => f.review_link_id === link.id);
      const rawScore =
        app?.['match_score'] !== null && app?.['match_score'] !== undefined
          ? Number(app['match_score'])
          : meta['match_score'] !== null && meta['match_score'] !== undefined
            ? Number(meta['match_score'])
            : null;

      candidates.push({
        candidate_id: candidateId,
        name: displayName,
        headline: link.blind_mode
          ? redactPiiForEmbedding(rawHeadline, realName) || null
          : rawHeadline || null,
        summary: link.blind_mode ? redactPiiForEmbedding(rawSummary, realName) : rawSummary,
        email: link.blind_mode ? null : typeof row['email'] === 'string' ? row['email'] : null,
        phone: link.blind_mode ? null : typeof row['phone'] === 'string' ? row['phone'] : null,
        location: link.blind_mode
          ? null
          : typeof meta['location'] === 'string'
            ? meta['location']
            : null,
        linkedin_url: link.blind_mode
          ? null
          : typeof meta['linkedin_url'] === 'string'
            ? meta['linkedin_url']
            : null,
        experience_years: Number(meta['experience_years'] ?? 0) || 0,
        skills: asStringArray(meta['skills']),
        matched_skills: asStringArray(reasoning['matched_skills'] ?? meta['matched_skills']),
        gaps: asStringArray(reasoning['gaps'] ?? meta['gaps']),
        education: asStringArray(meta['education']),
        certifications: asStringArray(meta['certifications']),
        work_experience: link.blind_mode
          ? redactList(asStringArray(meta['work_experience']), realName)
          : asStringArray(meta['work_experience']),
        skill_evidence: sanitizedEvidence,
        screening_answers: screeningAnswers,
        match_score: link.show_scores ? rawScore : null,
        score_breakdown: link.show_scores
          ? (reasoning['score_breakdown'] ?? meta['score_breakdown'] ?? null)
          : null,
        feedback: linkFeedback.map(sanitizeReviewerForPublic),
        consensus: summarizeConsensus(linkFeedback),
      });
    }

    return {
      job_id: jobId,
      label: link.label,
      role: jd.role,
      company_name: jd.company_name || 'Hiring Team',
      department: jd.department || null,
      blind_mode: link.blind_mode,
      show_scores: link.show_scores,
      expires_at: link.expires_at,
      candidates,
    };
  }

  async submitFeedback(jobId: string, input: SubmitHmFeedbackInput): Promise<DbRow> {
    const { ownerUserId, link } = await this.resolvePublicReviewLink(jobId, input.token);
    const allowed = link.candidate_ids.some(
      (id) => id.toLowerCase() === input.candidate_id.toLowerCase(),
    );
    if (!allowed) {
      throw new HttpError(403, 'This candidate is not part of this review shortlist.');
    }

    const store = this.getStore();
    const candidateRow = await store.getCandidate(ownerUserId, input.candidate_id);
    if (!candidateRow) {
      throw new HttpError(404, 'Candidate not found.');
    }

    const meta = asJsonObject(candidateRow['metadata']);
    const existing = parseStoredHmFeedback(meta['hm_feedback']);
    const nowIso = this.now().toISOString();
    const emailKey = input.reviewer_email.trim().toLowerCase();

    const prevIndex = existing.findIndex(
      (entry) =>
        entry.review_link_id === link.id && entry.reviewer_email.trim().toLowerCase() === emailKey,
    );

    const savedEntry: HiringManagerFeedback =
      prevIndex >= 0
        ? {
            ...existing[prevIndex]!,
            reviewer_name: input.reviewer_name,
            decision: input.decision,
            comment: input.comment ?? '',
            updated_at: nowIso,
          }
        : {
            id: randomUUID(),
            review_link_id: link.id,
            link_label: link.label,
            reviewer_name: input.reviewer_name,
            reviewer_email: input.reviewer_email.trim(),
            decision: input.decision,
            comment: input.comment ?? '',
            submitted_at: nowIso,
            updated_at: nowIso,
          };

    const nextList =
      prevIndex >= 0
        ? existing.map((item, idx) => (idx === prevIndex ? savedEntry : item))
        : [savedEntry, ...existing].slice(0, MAX_HM_FEEDBACK_PER_CANDIDATE);

    // GDPR Art. 22 safe: advisory feedback never mutates candidate pipeline status.
    await store.updateCandidateMetadata(ownerUserId, String(candidateRow['id']), {
      ...meta,
      hm_feedback: nextList,
    });

    const linkFeedback = nextList.filter((item) => item.review_link_id === link.id);
    return {
      status: 'saved',
      feedback: sanitizeReviewerForPublic(savedEntry),
      consensus: summarizeConsensus(linkFeedback),
      feedback_list: linkFeedback.map(sanitizeReviewerForPublic),
    };
  }
}

export function createReviewService(options: ReviewServiceOptions = {}): ReviewService {
  return new ReviewService(options);
}
