import { randomUUID } from 'node:crypto';

import type { DbRow, WorkspaceQueryStore } from '../db/workspace-query-store.js';
import type { Candidate } from '../schemas/candidate.js';
import { jobDescriptionSchema, type JobDescription } from '../schemas/jd.js';
import { HttpError } from '../types/errors.js';
import type { DetailedCandidateEvaluation } from './matching.js';
import { asJsonObject } from './session-service.js';

/**
 * Canonical session ↔ job ↔ candidate context loader shared by rubric,
 * JD reality-check, portal, and review services.
 */

export interface OwnedSessionJobContext {
  readonly sessionId: string;
  readonly jobId: string;
  readonly jdRaw: Record<string, unknown>;
  readonly jd: JobDescription;
}

export interface SessionCandidateEntry {
  readonly candidateId: string;
  readonly candidateRow: DbRow;
  readonly metadata: Record<string, unknown>;
  readonly applicationRow: DbRow | undefined;
  readonly model: Candidate;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function asFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function buildCandidateModel(row: DbRow, metadata: Record<string, unknown>): Candidate {
  return {
    candidate_id: typeof row['id'] === 'string' ? row['id'] : '',
    name: typeof row['full_name'] === 'string' ? row['full_name'] : 'Candidate',
    raw_text: typeof row['raw_resume_text'] === 'string' ? row['raw_resume_text'] : '',
    match_score:
      metadata['match_score'] !== null && metadata['match_score'] !== undefined
        ? asFiniteNumber(metadata['match_score'], 0)
        : null,
    matched_skills: [],
    gaps: [],
    experience_years: asFiniteNumber(metadata['experience_years'], 0),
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
    consent_at: typeof metadata['consent_at'] === 'string' ? metadata['consent_at'] : null,
    consent_version:
      typeof metadata['consent_version'] === 'string' ? metadata['consent_version'] : '1.0',
    source: typeof metadata['source'] === 'string' ? metadata['source'] : 'direct_upload',
  };
}

export function cloneCandidateModel(model: Candidate): Candidate {
  return {
    ...model,
    skills: [...model.skills],
    work_experience: [...model.work_experience],
    education: [...model.education],
    certifications: [...model.certifications],
    links: [...model.links],
    languages: [...model.languages],
  };
}

export async function resolveOwnedSessionJob(
  store: WorkspaceQueryStore,
  userId: string,
  sessionId: string,
): Promise<OwnedSessionJobContext> {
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
  return { sessionId, jobId, jdRaw, jd };
}

export async function collectSessionCandidates(
  store: WorkspaceQueryStore,
  userId: string,
  sessionId: string,
  jobId: string,
): Promise<SessionCandidateEntry[]> {
  const [candidates, applications, relationalList] = await Promise.all([
    store.listCandidates(userId),
    store.listApplications(userId),
    store.listSessionCandidates(sessionId),
  ]);
  const relationalIds = new Set(relationalList);

  const appsForJob = new Map<string, DbRow>();
  for (const app of applications) {
    const candidateId = app['candidate_id'];
    if (app['job_id'] === jobId && typeof candidateId === 'string') {
      appsForJob.set(candidateId, app);
    }
  }

  const entries: SessionCandidateEntry[] = [];
  for (const row of candidates) {
    const candidateId = row['id'];
    if (typeof candidateId !== 'string' || !candidateId) {
      continue;
    }
    const metadata = asJsonObject(row['metadata']);
    const sessionIds = asStringArray(metadata['session_ids']);
    const belongs =
      relationalIds.has(candidateId) ||
      appsForJob.has(candidateId) ||
      metadata['session_id'] === sessionId ||
      sessionIds.includes(sessionId);
    if (!belongs) {
      continue;
    }
    entries.push({
      candidateId,
      candidateRow: row,
      metadata,
      applicationRow: appsForJob.get(candidateId),
      model: buildCandidateModel(row, metadata),
    });
  }
  return entries;
}

/**
 * Non-destructively persist deterministic rubric scoring into both
 * `applications` and `candidates.metadata`, preserving status, notes,
 * manual star ratings, screening answers, and HM feedback.
 */
export async function persistCandidateEvaluation(
  store: WorkspaceQueryStore,
  userId: string,
  jobId: string,
  entry: SessionCandidateEntry,
  detailed: DetailedCandidateEvaluation,
  rubricVersion: number,
): Promise<void> {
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
