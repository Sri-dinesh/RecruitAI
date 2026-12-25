import type { AppConfig } from '../config/index.js';
import {
  createWorkspaceQueryStore,
  type DbRow,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import type { JobDescription } from '../schemas/jd.js';
import {
  DEFAULT_KNOCKOUT_RULES,
  DEFAULT_RUBRIC_WEIGHTS,
  MAX_RUBRIC_HISTORY,
  parseStoredKnockoutRules,
  parseStoredRubricHistory,
  parseStoredRubricWeights,
  RUBRIC_PRESETS,
  type KnockoutEvaluation,
  type KnockoutRules,
  type RubricRevision,
  type RubricWeights,
} from '../schemas/rubric.js';
import { evaluateCandidateDetailed } from './matching.js';
import {
  cloneCandidateModel,
  collectSessionCandidates,
  persistCandidateEvaluation,
  resolveOwnedSessionJob,
  type SessionCandidateEntry,
} from './session-job-context.js';
import { asJsonObject } from './session-service.js';

export interface RubricServiceOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly now?: () => Date;
}

interface ResolvedSessionJob {
  readonly sessionId: string;
  readonly jobId: string;
  readonly jdRaw: Record<string, unknown>;
  readonly jd: JobDescription;
  readonly weights: RubricWeights;
  readonly knockoutRules: KnockoutRules;
  readonly version: number;
  readonly updatedAt: string | null;
  readonly history: RubricRevision[];
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildRankMap(
  items: ReadonlyArray<{ candidateId: string; score: number; name: string }>,
): Map<string, number> {
  const sorted = [...items].sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const byName = a.name.localeCompare(b.name);
    return byName !== 0 ? byName : a.candidateId.localeCompare(b.candidateId);
  });
  const map = new Map<string, number>();
  sorted.forEach((item, index) => {
    map.set(item.candidateId, index + 1);
  });
  return map;
}

function storedKnockoutStatus(
  applicationRow: DbRow | undefined,
  metadata: Record<string, unknown>,
): 'passed' | 'flagged' | null {
  const reasoning = asJsonObject(applicationRow?.['match_reasoning']);
  const candidateKo = asJsonObject(reasoning['knockout_evaluation']);
  const metaKo = asJsonObject(metadata['knockout_evaluation']);
  const raw = candidateKo['status'] ?? metaKo['status'];
  return raw === 'passed' || raw === 'flagged' ? raw : null;
}

function storedMatchScore(
  applicationRow: DbRow | undefined,
  metadata: Record<string, unknown>,
): number | null {
  const appScore = applicationRow?.['match_score'];
  if (appScore !== null && appScore !== undefined && Number.isFinite(Number(appScore))) {
    return Number(appScore);
  }
  const metaScore = metadata['match_score'];
  if (metaScore !== null && metaScore !== undefined && Number.isFinite(Number(metaScore))) {
    return Number(metaScore);
  }
  return null;
}

export class RubricService {
  private readonly config: AppConfig | undefined;
  private store: WorkspaceQueryStore | undefined;
  private readonly now: () => Date;

  constructor(options: RubricServiceOptions = {}) {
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

  private async resolveSessionJob(userId: string, sessionId: string): Promise<ResolvedSessionJob> {
    const { jobId, jdRaw, jd } = await resolveOwnedSessionJob(this.getStore(), userId, sessionId);
    const weights = parseStoredRubricWeights(jdRaw['rubric_weights']);
    const knockoutRules = parseStoredKnockoutRules(jdRaw['knockout_rules']);
    const versionRaw = Number(jdRaw['rubric_version']);
    const version = Number.isFinite(versionRaw) && versionRaw >= 1 ? Math.trunc(versionRaw) : 1;
    const updatedAt =
      typeof jdRaw['rubric_updated_at'] === 'string' ? jdRaw['rubric_updated_at'] : null;
    const history = parseStoredRubricHistory(jdRaw['rubric_history']);

    return { sessionId, jobId, jdRaw, jd, weights, knockoutRules, version, updatedAt, history };
  }

  private async collectSessionCandidates(
    userId: string,
    sessionId: string,
    jobId: string,
  ): Promise<SessionCandidateEntry[]> {
    return collectSessionCandidates(this.getStore(), userId, sessionId, jobId);
  }

  private computeSummary(
    entries: readonly SessionCandidateEntry[],
    ctx: ResolvedSessionJob,
  ): {
    total_candidates: number;
    passed_count: number;
    flagged_count: number;
    avg_score: number;
  } {
    let passedCount = 0;
    let flaggedCount = 0;
    let totalScore = 0;

    for (const entry of entries) {
      const existingKo = storedKnockoutStatus(entry.applicationRow, entry.metadata);
      const existingScore = storedMatchScore(entry.applicationRow, entry.metadata);
      if (existingKo !== null && existingScore !== null) {
        totalScore += existingScore;
        if (existingKo === 'passed') {
          passedCount += 1;
        } else {
          flaggedCount += 1;
        }
      } else {
        const evalResult = evaluateCandidateDetailed(cloneCandidateModel(entry.model), ctx.jd, {
          weights: ctx.weights,
          knockoutRules: ctx.knockoutRules,
        });
        totalScore += existingScore ?? evalResult.totalScore;
        const koPassed = existingKo !== null ? existingKo === 'passed' : evalResult.knockout.passed;
        if (koPassed) {
          passedCount += 1;
        } else {
          flaggedCount += 1;
        }
      }
    }

    return {
      total_candidates: entries.length,
      passed_count: passedCount,
      flagged_count: flaggedCount,
      avg_score: entries.length > 0 ? round1(totalScore / entries.length) : 0,
    };
  }

  async getRubric(userId: string, sessionId: string): Promise<DbRow> {
    const ctx = await this.resolveSessionJob(userId, sessionId);
    const entries = await this.collectSessionCandidates(userId, sessionId, ctx.jobId);
    const summary = this.computeSummary(entries, ctx);

    return {
      session_id: ctx.sessionId,
      job_id: ctx.jobId,
      role: ctx.jd.role,
      weights: ctx.weights,
      knockout_rules: ctx.knockoutRules,
      presets: RUBRIC_PRESETS,
      rubric_version: ctx.version,
      rubric_updated_at: ctx.updatedAt,
      history: ctx.history,
      summary,
    };
  }

  async previewRubric(
    userId: string,
    sessionId: string,
    weights: RubricWeights,
    knockoutRules: KnockoutRules,
  ): Promise<DbRow> {
    const ctx = await this.resolveSessionJob(userId, sessionId);
    const entries = await this.collectSessionCandidates(userId, sessionId, ctx.jobId);

    const beforeItems: Array<{
      candidateId: string;
      name: string;
      score: number;
      knockout: KnockoutEvaluation;
    }> = [];
    const afterItems: Array<{
      candidateId: string;
      name: string;
      score: number;
      knockout: KnockoutEvaluation;
    }> = [];

    for (const entry of entries) {
      const beforeEval = evaluateCandidateDetailed(cloneCandidateModel(entry.model), ctx.jd, {
        weights: ctx.weights,
        knockoutRules: ctx.knockoutRules,
      });
      const afterEval = evaluateCandidateDetailed(cloneCandidateModel(entry.model), ctx.jd, {
        weights,
        knockoutRules,
      });
      const savedScore = storedMatchScore(entry.applicationRow, entry.metadata);
      beforeItems.push({
        candidateId: entry.candidateId,
        name: entry.model.name,
        score: savedScore ?? beforeEval.totalScore,
        knockout: beforeEval.knockout,
      });
      afterItems.push({
        candidateId: entry.candidateId,
        name: entry.model.name,
        score: afterEval.totalScore,
        knockout: afterEval.knockout,
      });
    }

    const oldRanks = buildRankMap(beforeItems);
    const newRanks = buildRankMap(afterItems);
    const afterById = new Map(afterItems.map((item) => [item.candidateId, item]));

    let passedCount = 0;
    let flaggedCount = 0;
    let newlyFlaggedCount = 0;
    let beforeSum = 0;
    let afterSum = 0;

    const candidatesDelta = beforeItems.map((before) => {
      const after = afterById.get(before.candidateId)!;
      const oldRank = oldRanks.get(before.candidateId) ?? 1;
      const newRank = newRanks.get(before.candidateId) ?? 1;
      const delta = round1(after.score - before.score);
      const newlyFlagged = before.knockout.passed && !after.knockout.passed;

      beforeSum += before.score;
      afterSum += after.score;
      if (after.knockout.passed) {
        passedCount += 1;
      } else {
        flaggedCount += 1;
      }
      if (newlyFlagged) {
        newlyFlaggedCount += 1;
      }

      return {
        candidate_id: before.candidateId,
        name: before.name,
        old_score: before.score,
        new_score: after.score,
        delta,
        old_rank: oldRank,
        new_rank: newRank,
        rank_delta: oldRank - newRank,
        knockout_status: after.knockout.status,
        newly_flagged: newlyFlagged,
        failed_reasons: after.knockout.failed_reasons,
      };
    });

    candidatesDelta.sort((a, b) => a.new_rank - b.new_rank);
    const avgBefore = entries.length > 0 ? round1(beforeSum / entries.length) : 0;
    const avgAfter = entries.length > 0 ? round1(afterSum / entries.length) : 0;

    return {
      session_id: ctx.sessionId,
      job_id: ctx.jobId,
      weights,
      knockout_rules: knockoutRules,
      summary: {
        total_candidates: entries.length,
        passed_count: passedCount,
        flagged_count: flaggedCount,
        newly_flagged_count: newlyFlaggedCount,
        avg_score_before: avgBefore,
        avg_score_after: avgAfter,
        avg_delta: round1(avgAfter - avgBefore),
      },
      candidates: candidatesDelta,
    };
  }

  async applyRubric(
    userId: string,
    sessionId: string,
    weights: RubricWeights,
    knockoutRules: KnockoutRules,
    note?: string,
  ): Promise<DbRow> {
    const store = this.getStore();
    const ctx = await this.resolveSessionJob(userId, sessionId);
    const entries = await this.collectSessionCandidates(userId, sessionId, ctx.jobId);
    const nowIso = this.now().toISOString();
    const nextVersion = ctx.version + 1;

    const revision: RubricRevision = {
      version: nextVersion,
      at: nowIso,
      actor: userId,
      weights: { ...weights },
      knockout_rules: {
        min_experience_years: knockoutRules.min_experience_years,
        must_have_skills: [...knockoutRules.must_have_skills],
        location_keywords: [...knockoutRules.location_keywords],
        min_match_score: knockoutRules.min_match_score,
      },
      note: note?.trim() ? note.trim() : null,
    };

    const nextHistory = [revision, ...ctx.history].slice(0, MAX_RUBRIC_HISTORY);
    const nextJdStructured: Record<string, unknown> = {
      ...ctx.jdRaw,
      rubric_weights: revision.weights,
      knockout_rules: revision.knockout_rules,
      rubric_version: nextVersion,
      rubric_updated_at: nowIso,
      rubric_history: nextHistory,
    };

    await store.updateJobStructured(userId, ctx.jobId, nextJdStructured);

    let passedCount = 0;
    let flaggedCount = 0;
    let scoreSum = 0;

    const rescored: DbRow[] = [];
    for (const entry of entries) {
      const oldScore = storedMatchScore(entry.applicationRow, entry.metadata) ?? 0;
      const detailed = evaluateCandidateDetailed(cloneCandidateModel(entry.model), ctx.jd, {
        weights: revision.weights,
        knockoutRules: revision.knockout_rules,
      });

      scoreSum += detailed.totalScore;
      if (detailed.knockout.passed) {
        passedCount += 1;
      } else {
        flaggedCount += 1;
      }

      await persistCandidateEvaluation(store, userId, ctx.jobId, entry, detailed, nextVersion);

      rescored.push({
        candidate_id: entry.candidateId,
        name: entry.model.name,
        old_score: oldScore,
        new_score: detailed.totalScore,
        delta: round1(detailed.totalScore - oldScore),
        knockout_status: detailed.knockout.status,
        failed_reasons: detailed.knockout.failed_reasons,
      });
    }

    return {
      session_id: ctx.sessionId,
      job_id: ctx.jobId,
      role: ctx.jd.role,
      weights: revision.weights,
      knockout_rules: revision.knockout_rules,
      presets: RUBRIC_PRESETS,
      rubric_version: nextVersion,
      rubric_updated_at: nowIso,
      history: nextHistory,
      summary: {
        total_candidates: entries.length,
        passed_count: passedCount,
        flagged_count: flaggedCount,
        avg_score: entries.length > 0 ? round1(scoreSum / entries.length) : 0,
      },
      rescored,
    };
  }

  async resetRubric(userId: string, sessionId: string): Promise<DbRow> {
    return this.applyRubric(
      userId,
      sessionId,
      { ...DEFAULT_RUBRIC_WEIGHTS },
      {
        min_experience_years: DEFAULT_KNOCKOUT_RULES.min_experience_years,
        must_have_skills: [],
        location_keywords: [],
        min_match_score: DEFAULT_KNOCKOUT_RULES.min_match_score,
      },
      'Reset to default balanced rubric',
    );
  }
}

export function createRubricService(options: RubricServiceOptions = {}): RubricService {
  return new RubricService(options);
}
