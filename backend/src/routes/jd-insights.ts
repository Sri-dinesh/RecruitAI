import { randomUUID } from 'node:crypto';

import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import {
  createWorkspaceQueryStore,
  type DbRow,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import type { Candidate } from '../schemas/candidate.js';
import { jobDescriptionSchema } from '../schemas/jd.js';
import {
  parseStoredKnockoutRules,
  parseStoredRubricWeights,
} from '../schemas/rubric.js';
import { analyzeJdRealityCheck } from '../services/jd-reality-check.js';
import { evaluateCandidateDetailed } from '../services/matching.js';
import { asJsonObject } from '../services/session-service.js';
import { HttpError } from '../types/errors.js';

export const jdAdjustmentSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move_skill_to_preferred'),
    skill: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal('move_skill_to_required'),
    skill: z.string().trim().min(1).max(100),
  }),
  z.object({
    action: z.literal('set_experience_years'),
    experience_years: z.number().int().min(0).max(40),
  }),
]);

export type JdAdjustmentRequest = z.infer<typeof jdAdjustmentSchema>;

export interface JdInsightsRouterOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly auth?: RequestHandler;
}

function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function buildCandidateModel(row: DbRow, metadata: Record<string, unknown>): Candidate {
  return {
    candidate_id: typeof row['id'] === 'string' ? row['id'] : '',
    name: typeof row['full_name'] === 'string' ? row['full_name'] : 'Candidate',
    raw_text: typeof row['raw_resume_text'] === 'string' ? row['raw_resume_text'] : '',
    match_score:
      metadata['match_score'] !== null && metadata['match_score'] !== undefined
        ? asNumber(metadata['match_score'], 0)
        : null,
    matched_skills: [],
    gaps: [],
    experience_years: asNumber(metadata['experience_years'], 0),
    red_flags: [],
    email: typeof row['email'] === 'string' ? row['email'] : null,
    phone: typeof row['phone'] === 'string' ? row['phone'] : null,
    location: typeof metadata['location'] === 'string' ? metadata['location'] : null,
    headline: typeof metadata['headline'] === 'string' ? metadata['headline'] : null,
    summary: typeof metadata['summary'] === 'string' ? metadata['summary'] : null,
    skills: asStringArray(metadata['skills']),
    work_experience: asStringArray(metadata['work_experience']),
    education: asStringArray(metadata['education']),
    certifications: asStringArray(metadata['certifications']),
    links: asStringArray(metadata['links']),
    languages: asStringArray(metadata['languages']),
    consent_at: null,
    consent_version: '1.0',
    source: typeof metadata['source'] === 'string' ? metadata['source'] : 'direct_upload',
  };
}

async function resolveSessionJobAndCandidates(
  store: WorkspaceQueryStore,
  userId: string,
  sessionId: string,
) {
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
  const candidates = await store.listCandidates(userId);
  const applications = await store.listApplications(userId);
  const relationalIds = new Set(await store.listSessionCandidates(sessionId));

  const appsForJob = new Map<string, DbRow>();
  for (const app of applications) {
    if (app['job_id'] === jobId && typeof app['candidate_id'] === 'string') {
      appsForJob.set(app['candidate_id'], app);
    }
  }

  const entries: Array<{
    candidateId: string;
    metadata: Record<string, unknown>;
    applicationRow: DbRow | undefined;
    model: Candidate;
  }> = [];

  for (const row of candidates) {
    const candidateId = row['id'];
    if (typeof candidateId !== 'string' || !candidateId) continue;
    const metadata = asJsonObject(row['metadata']);
    const sessionIds = asStringArray(metadata['session_ids']);
    const belongs =
      relationalIds.has(candidateId) ||
      appsForJob.has(candidateId) ||
      metadata['session_id'] === sessionId ||
      sessionIds.includes(sessionId);
    if (!belongs) continue;
    entries.push({
      candidateId,
      metadata,
      applicationRow: appsForJob.get(candidateId),
      model: buildCandidateModel(row, metadata),
    });
  }

  return { jobId, jdRaw, jd, entries };
}

/**
 * Mounted under `/api/sessions`.
 *
 * - GET  /:session_id/jd/reality-check
 * - POST /:session_id/jd/apply-adjustment
 */
export function createJdInsightsRouter(options: JdInsightsRouterOptions = {}): Router {
  const router = Router();
  const store =
    options.queryStore ??
    createWorkspaceQueryStore(options.config === undefined ? {} : { config: options.config });
  const auth =
    options.auth ?? (options.config ? requireAuth({ config: options.config }) : requireAuth());

  router.get('/:session_id/jd/reality-check', auth, async (req, res) => {
    const userId = getCurrentUserId();
    const sessionId = param(req.params['session_id']);
    const { jobId, jdRaw, jd, entries } = await resolveSessionJobAndCandidates(
      store,
      userId,
      sessionId,
    );
    const knockoutRules = parseStoredKnockoutRules(jdRaw['knockout_rules']);
    const scores = new Map<string, number>();
    for (const e of entries) {
      const appScore = e.applicationRow?.['match_score'];
      const rawScore =
        appScore !== null && appScore !== undefined ? asNumber(appScore) : asNumber(e.metadata['match_score']);
      scores.set(e.candidateId, rawScore);
    }

    const report = analyzeJdRealityCheck(
      jd,
      entries.map((e) => e.model),
      knockoutRules,
      scores,
    );
    res.json({ session_id: sessionId, job_id: jobId, role: jd.role, ...report });
  });

  router.post(
    '/:session_id/jd/apply-adjustment',
    auth,
    validateBody(jdAdjustmentSchema),
    async (req, res) => {
      const userId = getCurrentUserId();
      const sessionId = param(req.params['session_id']);
      const body = req.body as JdAdjustmentRequest;
      const { jobId, jdRaw, jd, entries } = await resolveSessionJobAndCandidates(
        store,
        userId,
        sessionId,
      );

      let nextRequired = [...(jd.required_skills ?? [])];
      let nextPreferred = [...(jd.preferred_skills ?? [])];
      let nextExperience = jd.experience_years ?? 0;

      if (body.action === 'move_skill_to_preferred') {
        const needle = body.skill.toLowerCase();
        const found = nextRequired.find((s) => s.toLowerCase() === needle);
        if (!found) {
          throw new HttpError(404, `Required skill "${body.skill}" not found.`);
        }
        nextRequired = nextRequired.filter((s) => s.toLowerCase() !== needle);
        if (!nextPreferred.some((s) => s.toLowerCase() === needle)) {
          nextPreferred.push(found);
        }
      } else if (body.action === 'move_skill_to_required') {
        const needle = body.skill.toLowerCase();
        const found = nextPreferred.find((s) => s.toLowerCase() === needle);
        if (!found) {
          throw new HttpError(404, `Preferred skill "${body.skill}" not found.`);
        }
        nextPreferred = nextPreferred.filter((s) => s.toLowerCase() !== needle);
        if (!nextRequired.some((s) => s.toLowerCase() === needle)) {
          nextRequired.push(found);
        }
      } else if (body.action === 'set_experience_years') {
        nextExperience = body.experience_years;
      }

      // Preserve every non-JD property (rubric_*, public_portal, review_links).
      const nextJdRaw: Record<string, unknown> = {
        ...jdRaw,
        required_skills: nextRequired,
        preferred_skills: nextPreferred,
        experience_years: nextExperience,
      };
      const nextJd = jobDescriptionSchema.parse(nextJdRaw);
      await store.updateJobStructured(userId, jobId, nextJdRaw);

      const weights = parseStoredRubricWeights(nextJdRaw['rubric_weights']);
      const knockoutRules = parseStoredKnockoutRules(nextJdRaw['knockout_rules']);
      const versionRaw = Number(nextJdRaw['rubric_version']);
      const rubricVersion =
        Number.isFinite(versionRaw) && versionRaw >= 1 ? Math.trunc(versionRaw) : 1;

      const updatedScores = new Map<string, number>();
      const updatedModels: Candidate[] = [];

      for (const entry of entries) {
        const modelCopy: Candidate = {
          ...entry.model,
          skills: [...entry.model.skills],
          work_experience: [...entry.model.work_experience],
          education: [...entry.model.education],
          certifications: [...entry.model.certifications],
          links: [...entry.model.links],
          languages: [...entry.model.languages],
        };
        const detailed = evaluateCandidateDetailed(modelCopy, nextJd, { weights, knockoutRules });
        updatedScores.set(entry.candidateId, detailed.totalScore);
        updatedModels.push(detailed.candidate);

        const prevReasoning = asJsonObject(entry.applicationRow?.['match_reasoning']);
        const nextReasoning: Record<string, unknown> = {
          ...prevReasoning,
          matched_skills: detailed.candidate.matched_skills ?? [],
          gaps: detailed.candidate.gaps ?? [],
          red_flags: detailed.candidate.red_flags ?? [],
          summary: detailed.candidate.summary ?? '',
          score_breakdown: detailed.breakdown,
          knockout_evaluation: detailed.knockout,
          skill_evidence: detailed.evidence,
          rubric_version: rubricVersion,
        };

        const existingStatus =
          typeof entry.applicationRow?.['status'] === 'string' && entry.applicationRow['status']
            ? entry.applicationRow['status']
            : typeof entry.metadata['status'] === 'string' && entry.metadata['status']
              ? entry.metadata['status']
              : 'new';

        const appId = entry.applicationRow?.['id'];
        if (typeof appId === 'string' && appId) {
          await store.updateApplication(userId, appId, {
            match_score: detailed.totalScore,
            match_reasoning: nextReasoning,
          });
        } else {
          await store.insertApplication({
            id: randomUUID(),
            jobId,
            candidateId: entry.candidateId,
            userId,
            matchScore: detailed.totalScore,
            matchReasoning: nextReasoning,
            status: existingStatus,
          });
        }

        await store.updateCandidateMetadata(userId, entry.candidateId, {
          ...entry.metadata,
          match_score: detailed.totalScore,
          matched_skills: detailed.candidate.matched_skills ?? [],
          gaps: detailed.candidate.gaps ?? [],
          red_flags: detailed.candidate.red_flags ?? [],
          summary: detailed.candidate.summary ?? '',
          score_breakdown: detailed.breakdown,
          knockout_evaluation: detailed.knockout,
          skill_evidence: detailed.evidence,
          rubric_version: rubricVersion,
        });
      }

      const realityCheck = analyzeJdRealityCheck(nextJd, updatedModels, knockoutRules, updatedScores);
      res.json({
        status: 'applied',
        adjustment: body,
        jd_structured: nextJdRaw,
        reality_check: { session_id: sessionId, job_id: jobId, role: nextJd.role, ...realityCheck },
      });
    },
  );

  return router;
}
