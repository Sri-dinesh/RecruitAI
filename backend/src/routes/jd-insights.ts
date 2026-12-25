import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import {
  createWorkspaceQueryStore,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import type { Candidate } from '../schemas/candidate.js';
import { jobDescriptionSchema } from '../schemas/jd.js';
import { parseStoredKnockoutRules, parseStoredRubricWeights } from '../schemas/rubric.js';
import { analyzeJdRealityCheck } from '../services/jd-reality-check.js';
import { evaluateCandidateDetailed } from '../services/matching.js';
import {
  asFiniteNumber,
  cloneCandidateModel,
  collectSessionCandidates,
  persistCandidateEvaluation,
  resolveOwnedSessionJob,
} from '../services/session-job-context.js';
import { HttpError } from '../types/errors.js';
import { routeParam } from './params.js';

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
    const sessionId = routeParam(req.params['session_id']);
    const { jobId, jdRaw, jd } = await resolveOwnedSessionJob(store, userId, sessionId);
    const entries = await collectSessionCandidates(store, userId, sessionId, jobId);
    const knockoutRules = parseStoredKnockoutRules(jdRaw['knockout_rules']);
    const scores = new Map<string, number>();
    for (const e of entries) {
      const appScore = e.applicationRow?.['match_score'];
      const rawScore =
        appScore !== null && appScore !== undefined
          ? asFiniteNumber(appScore)
          : asFiniteNumber(e.metadata['match_score']);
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
      const sessionId = routeParam(req.params['session_id']);
      const body = req.body as JdAdjustmentRequest;
      const { jobId, jdRaw, jd } = await resolveOwnedSessionJob(store, userId, sessionId);
      const entries = await collectSessionCandidates(store, userId, sessionId, jobId);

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
        const detailed = evaluateCandidateDetailed(cloneCandidateModel(entry.model), nextJd, {
          weights,
          knockoutRules,
        });
        updatedScores.set(entry.candidateId, detailed.totalScore);
        updatedModels.push(detailed.candidate);
        await persistCandidateEvaluation(store, userId, jobId, entry, detailed, rubricVersion);
      }

      const realityCheck = analyzeJdRealityCheck(
        nextJd,
        updatedModels,
        knockoutRules,
        updatedScores,
      );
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
