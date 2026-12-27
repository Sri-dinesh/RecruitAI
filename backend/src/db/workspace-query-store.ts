import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, gte, inArray, isNotNull, lt, or, sql, type SQL } from 'drizzle-orm';

import { getConfig, type AppConfig } from '../config/index.js';
import { getDb, getReadDb, type Database } from './client.js';
import { getFallbackDatabase, type FallbackDatabase } from './fallback.js';
import { traceStoreMethods } from '../telemetry/tracing.js';
import {
  applications,
  candidates,
  chatMessages,
  chatSessions,
  interviews,
  jobs,
  processedEvents,
  resumeChunks,
  sessionCandidates,
  users,
} from './schema.js';

/**
 * Data-access contract for the Phase 15 routes (sessions, evaluate, reports,
 * analytics, users, privacy).
 *
 * `workspace-store.ts` is intentionally narrow: it only covers what the
 * campaign/persistence services need. These routes mirror Python's direct
 * Supabase table access, so they need a wider set of tenant-scoped reads and
 * cascades. Every method below filters by the authenticated `userId` (or by a
 * session/candidate id that was itself resolved through a tenant-scoped query)
 * unless Python's own behavior is global and safe.
 *
 * Rows are returned as snake_case dictionaries, exactly like the Python
 * Supabase responses, so services can be a direct port of the route code.
 * Both implementations live in this file; no route or service knows which
 * storage backend is active.
 */

export type DbRow = Record<string, unknown>;

export interface SessionInsert {
  readonly id: string;
  readonly userId: string;
  readonly title: string;
  readonly jobId?: string | null;
}

export interface ChatMessageInsert {
  readonly sessionId: string;
  readonly userId: string;
  readonly role: string;
  readonly content: string;
  readonly metadata?: Record<string, unknown> | null;
}

export interface CandidateInsert {
  readonly id: string;
  readonly userId: string;
  readonly fullName: string;
  readonly email: string | null;
  readonly rawResumeText: string;
  readonly metadata: Record<string, unknown>;
}

export interface ApplicationInsert {
  readonly id: string;
  readonly jobId: string;
  readonly candidateId: string;
  readonly userId: string;
  readonly matchScore: number;
  readonly matchReasoning: Record<string, unknown>;
  readonly status: string;
}

export interface ChatMessageQuery {
  readonly descending?: boolean;
  readonly limit?: number;
}

/**
 * Bounded list pagination.
 *
 * `limit` is clamped to `DB_LIST_MAX_LIMIT` (default 1000), which matches the
 * PostgREST row cap the Python backend ran under. `offset` is provided for
 * small admin lists; large sweeps use `KeysetQuery` instead.
 */
export interface ListQuery {
  readonly limit?: number;
  readonly offset?: number;
}

/** Keyset cursor for large, resumable scans. `after` is the last seen id. */
export interface KeysetQuery {
  readonly after?: string;
  readonly limit?: number;
}

/** Resolve a requested limit against the configured hard cap. */
export function resolveListLimit(config: AppConfig, requested?: number): number {
  const max = config.database.listMaxLimit;
  if (requested === undefined) {
    return max;
  }
  const value = Math.trunc(requested);
  return Number.isFinite(value) && value > 0 ? Math.min(value, max) : max;
}

/** Resolve a requested offset; negative/NaN offsets become 0. */
export function resolveListOffset(requested?: number): number {
  if (requested === undefined) {
    return 0;
  }
  const value = Math.trunc(requested);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export interface NewInterviewRecord {
  readonly id: string;
  readonly applicationId: string | null;
  readonly candidateId: string | null;
  readonly userId: string;
  readonly scheduledAt: Date | null;
  readonly durationMinutes: number;
  readonly mode: string;
  readonly meetingLink: string | null;
  readonly status: string;
  readonly feedback: Record<string, unknown>;
}

export interface InterviewUpdatePatch {
  readonly scheduledAt?: Date | null;
  readonly durationMinutes?: number;
  readonly mode?: string;
  readonly meetingLink?: string | null;
  readonly status?: string;
  readonly feedback?: Record<string, unknown>;
}

export interface WorkspaceQueryStore {
  /**
   * Backing store label for readiness diagnostics. Never a connection string
   * or any other internal detail.
   */
  readonly kind: 'postgresql' | 'sqlite_fallback';

  /** Cheap round trip used by the readiness probe. */
  ping(): Promise<void>;

  // ── Sessions ──────────────────────────────────────────────────────────────
  listSessions(userId: string, query?: ListQuery): Promise<DbRow[]>;
  getSession(userId: string, sessionId: string): Promise<DbRow | undefined>;
  insertSession(record: SessionInsert): Promise<void>;
  updateSession(
    userId: string,
    sessionId: string,
    patch: Record<string, unknown>,
  ): Promise<DbRow | undefined>;
  deleteSession(userId: string, sessionId: string): Promise<void>;
  resetWorkspace(userId: string): Promise<void>;

  // ── Chat messages ─────────────────────────────────────────────────────────
  insertChatMessage(record: ChatMessageInsert): Promise<void>;
  listChatMessages(userId: string, sessionId: string, query?: ChatMessageQuery): Promise<DbRow[]>;
  deleteChatMessagesBefore(
    userId: string | undefined,
    cutoffIso: string,
    batchSize?: number,
  ): Promise<number>;
  countChatMessagesBefore(userId: string | undefined, cutoffIso: string): Promise<number>;

  // ── Candidates ────────────────────────────────────────────────────────────
  listCandidates(userId: string, query?: ListQuery): Promise<DbRow[]>;
  getCandidate(userId: string, candidateId: string): Promise<DbRow | undefined>;
  insertCandidate(record: CandidateInsert): Promise<void>;
  updateCandidateMetadata(
    userId: string,
    candidateId: string,
    metadata: Record<string, unknown>,
  ): Promise<DbRow | undefined>;
  listCandidatesCreatedSince(
    userId: string,
    cutoffIso: string,
    query?: KeysetQuery,
  ): Promise<DbRow[]>;
  clearRawResumeTextBefore(
    userId: string | undefined,
    cutoffIso: string,
    batchSize?: number,
  ): Promise<number>;
  countCandidatesBefore(userId: string | undefined, cutoffIso: string): Promise<number>;
  deleteCandidate(userId: string, candidateId: string): Promise<void>;

  // ── Jobs ──────────────────────────────────────────────────────────────────
  listJobs(userId: string, query?: ListQuery): Promise<DbRow[]>;
  getJobStructured(userId: string, jobId: string): Promise<DbRow | undefined>;
  updateJobStructured(
    userId: string,
    jobId: string,
    jdStructured: Record<string, unknown>,
  ): Promise<DbRow | undefined>;
  /** Public-portal primary-key lookup; callers MUST verify enabled state and share token. */
  getPublicJobById(jobId: string): Promise<DbRow | undefined>;
  /** Find the latest campaign session linked to a job for a tenant. */
  findSessionIdForJob(userId: string, jobId: string): Promise<string | undefined>;

  // ── Applications ──────────────────────────────────────────────────────────
  listApplications(userId: string, query?: ListQuery): Promise<DbRow[]>;
  getApplicationForCandidate(
    userId: string,
    candidateId: string,
    jobId?: string,
  ): Promise<DbRow | undefined>;
  listApplicationsForCandidate(
    userId: string,
    candidateId: string,
    query?: ListQuery,
  ): Promise<DbRow[]>;
  insertApplication(record: ApplicationInsert): Promise<void>;
  updateApplication(
    userId: string,
    applicationId: string,
    patch: Record<string, unknown>,
  ): Promise<DbRow | undefined>;
  updateApplicationStatusForCandidate(
    userId: string,
    candidateId: string,
    status: string,
  ): Promise<void>;
  deleteApplicationsForCandidate(userId: string, candidateId: string): Promise<void>;

  // ── Interviews ────────────────────────────────────────────────────────────
  listInterviews(
    userId: string,
    candidateIds?: readonly string[],
    query?: ListQuery,
  ): Promise<DbRow[]>;
  listInterviewsForCandidate(
    userId: string,
    candidateId: string,
    query?: ListQuery,
  ): Promise<DbRow[]>;
  getInterview(userId: string, interviewId: string): Promise<DbRow | undefined>;
  insertInterview(record: NewInterviewRecord): Promise<DbRow>;
  updateInterview(
    userId: string,
    interviewId: string,
    patch: InterviewUpdatePatch,
  ): Promise<DbRow | undefined>;
  deleteInterviewsForCandidate(userId: string, candidateId: string): Promise<void>;

  // ── Session ↔ candidate links ─────────────────────────────────────────────
  listSessionCandidates(sessionId: string): Promise<string[]>;
  listSessionCandidatesForSessions(sessionIds: readonly string[]): Promise<DbRow[]>;
  upsertSessionCandidate(sessionId: string, candidateId: string): Promise<void>;
  /** Batch link rows for a legacy-metadata backfill; one multi-row insert. */
  upsertSessionCandidates(
    links: readonly { readonly sessionId: string; readonly candidateId: string }[],
  ): Promise<void>;
  deleteSessionCandidatesForSession(sessionId: string): Promise<void>;
  deleteSessionCandidatesForCandidate(candidateId: string): Promise<void>;
  deleteSessionCandidatesForUser(userId: string): Promise<void>;

  // ── Resume chunks ─────────────────────────────────────────────────────────
  countResumeChunks(userId: string, candidateId: string): Promise<number>;
  deleteResumeChunksForCandidate(userId: string, candidateId: string): Promise<void>;

  // ── Users ─────────────────────────────────────────────────────────────────
  getUser(userId: string): Promise<DbRow | undefined>;
  /** Tenant ids for operational sweeps; never used to read tenant data. */
  listUserIds(query?: KeysetQuery): Promise<string[]>;
  updateUser(userId: string, patch: Record<string, unknown>): Promise<DbRow | undefined>;
  deleteUser(userId: string): Promise<void>;
  purgeUserAccount(userId: string): Promise<void>;
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

function toIsoString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function numericOrNull(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** Candidate/application/session patches are snake_case dictionaries. */
function normalizePatch(patch: Record<string, unknown>): Record<string, unknown> {
  return { ...patch };
}

// ─── Drizzle/PostgreSQL implementation ───────────────────────────────────────

type DrizzleSession = typeof chatSessions.$inferSelect;
type DrizzleMessage = typeof chatMessages.$inferSelect;
type DrizzleCandidate = typeof candidates.$inferSelect;
type DrizzleJob = typeof jobs.$inferSelect;
type DrizzleApplication = typeof applications.$inferSelect;
type DrizzleInterview = typeof interviews.$inferSelect;
type DrizzleUser = typeof users.$inferSelect;

function drizzleSessionRow(row: DrizzleSession): DbRow {
  return {
    id: row.id,
    user_id: row.userId,
    job_id: row.jobId,
    title: row.title,
    last_intent: row.lastIntent,
    pending_confirmation: row.pendingConfirmation,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleMessageRow(row: DrizzleMessage): DbRow {
  return {
    id: row.id,
    session_id: row.sessionId,
    user_id: row.userId,
    role: row.role,
    content: row.content,
    metadata: row.metadata,
    created_at: toIsoString(row.createdAt),
  };
}

function drizzleCandidateRow(row: DrizzleCandidate): DbRow {
  return {
    id: row.id,
    user_id: row.userId,
    full_name: row.fullName,
    email: row.email,
    phone: row.phone,
    resume_file_url: row.resumeFileUrl,
    raw_resume_text: row.rawResumeText,
    metadata: row.metadata,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleJobRow(row: DrizzleJob): DbRow {
  return {
    id: row.id,
    user_id: row.userId,
    title: row.title,
    raw_jd: row.rawJd,
    jd_structured: row.jdStructured,
    status: row.status,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleApplicationRow(row: DrizzleApplication): DbRow {
  return {
    id: row.id,
    job_id: row.jobId,
    candidate_id: row.candidateId,
    user_id: row.userId,
    match_score: numericOrNull(row.matchScore),
    match_reasoning: row.matchReasoning,
    status: row.status,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleInterviewRow(row: DrizzleInterview): DbRow {
  return {
    id: row.id,
    application_id: row.applicationId,
    candidate_id: row.candidateId,
    user_id: row.userId,
    scheduled_at: toIsoString(row.scheduledAt),
    duration_minutes: row.durationMinutes,
    mode: row.mode,
    meeting_link: row.meetingLink,
    status: row.status,
    feedback: row.feedback,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleUserRow(row: DrizzleUser): DbRow {
  return {
    id: row.id,
    email: row.email,
    full_name: row.fullName,
    avatar_url: row.avatarUrl,
    phone: row.phone,
    company_name: row.companyName,
    company_website: row.companyWebsite,
    role: row.role,
    preferences: row.preferences,
    last_sign_in_at: toIsoString(row.lastSignInAt),
    credits_balance: row.creditsBalance,
    created_at: toIsoString(row.createdAt),
    updated_at: toIsoString(row.updatedAt),
  };
}

function drizzleApplicationPatch(
  patch: Record<string, unknown>,
): Partial<typeof applications.$inferInsert> {
  const values: Partial<typeof applications.$inferInsert> = { updatedAt: new Date() };
  if ('status' in patch && typeof patch['status'] === 'string') {
    values.status = patch['status'];
  }
  if ('match_reasoning' in patch) {
    values.matchReasoning = jsonObject(patch['match_reasoning']);
  }
  if ('match_score' in patch) {
    values.matchScore = numericOrNull(patch['match_score']);
  }
  return values;
}

function drizzleSessionPatch(
  patch: Record<string, unknown>,
): Partial<typeof chatSessions.$inferInsert> {
  const values: Partial<typeof chatSessions.$inferInsert> = { updatedAt: new Date() };
  if ('title' in patch && typeof patch['title'] === 'string') {
    values.title = patch['title'];
  }
  if ('job_id' in patch) {
    const jobId = patch['job_id'];
    values.jobId = typeof jobId === 'string' ? jobId : null;
  }
  if ('last_intent' in patch) {
    const intent = patch['last_intent'];
    values.lastIntent = typeof intent === 'string' ? intent : null;
  }
  if ('pending_confirmation' in patch) {
    values.pendingConfirmation = jsonObject(patch['pending_confirmation']);
  }
  return values;
}

function drizzleUserPatch(patch: Record<string, unknown>): Partial<typeof users.$inferInsert> {
  const values: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  const textFields = {
    full_name: 'fullName',
    avatar_url: 'avatarUrl',
    phone: 'phone',
    company_name: 'companyName',
    company_website: 'companyWebsite',
    role: 'role',
  } as const;
  for (const [column, property] of Object.entries(textFields)) {
    if (column in patch) {
      const value = patch[column];
      if (typeof value === 'string') {
        values[property] = value;
      }
    }
  }
  if ('preferences' in patch) {
    values.preferences = (jsonObject(patch['preferences']) ?? {}) as Record<string, unknown>;
  }
  return values;
}

export function createDrizzleWorkspaceQueryStore(
  db: Database,
  config: AppConfig = getConfig(),
): WorkspaceQueryStore {
  return {
    kind: 'postgresql',

    async ping() {
      // Same probe semantics as Python's `table("chat_sessions").select("id").limit(1)`:
      // confirm the connection and schema are reachable without reading tenant data.
      await db.select({ id: chatSessions.id }).from(chatSessions).limit(1);
    },

    async listSessions(userId, query = {}) {
      const rows = await db
        .select()
        .from(chatSessions)
        .where(eq(chatSessions.userId, userId))
        .orderBy(desc(chatSessions.updatedAt), desc(chatSessions.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleSessionRow);
    },

    async getSession(userId, sessionId) {
      const rows = await db
        .select()
        .from(chatSessions)
        .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
        .limit(1);
      return rows[0] ? drizzleSessionRow(rows[0]) : undefined;
    },

    async insertSession(record) {
      await db.insert(chatSessions).values({
        id: record.id,
        userId: record.userId,
        title: record.title,
        jobId: record.jobId ?? null,
      });
    },

    async updateSession(userId, sessionId, patch) {
      const rows = await db
        .update(chatSessions)
        .set(drizzleSessionPatch(normalizePatch(patch)))
        .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)))
        .returning();
      return rows[0] ? drizzleSessionRow(rows[0]) : undefined;
    },

    async deleteSession(userId, sessionId) {
      await db
        .delete(chatSessions)
        .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId)));
    },

    async resetWorkspace(userId) {
      await this.deleteSessionCandidatesForUser(userId);
      await db.delete(chatMessages).where(eq(chatMessages.userId, userId));
      await db.delete(interviews).where(eq(interviews.userId, userId));
      await db.delete(applications).where(eq(applications.userId, userId));
      await db.delete(resumeChunks).where(eq(resumeChunks.userId, userId));
      await db.delete(candidates).where(eq(candidates.userId, userId));
      await db.delete(chatSessions).where(eq(chatSessions.userId, userId));
      await db.delete(jobs).where(eq(jobs.userId, userId));
    },

    async insertChatMessage(record) {
      await db.insert(chatMessages).values({
        sessionId: record.sessionId,
        userId: record.userId,
        role: record.role,
        content: record.content,
        metadata: record.metadata ?? null,
      });
    },

    async listChatMessages(userId, sessionId, query = {}) {
      const direction = query.descending
        ? desc(chatMessages.createdAt)
        : asc(chatMessages.createdAt);
      const tiebreak = query.descending ? desc(chatMessages.id) : asc(chatMessages.id);
      const base = db
        .select()
        .from(chatMessages)
        .where(and(eq(chatMessages.sessionId, sessionId), eq(chatMessages.userId, userId)))
        .orderBy(direction, tiebreak)
        .limit(resolveListLimit(config, query.limit));
      const rows = await base;
      return rows.map(drizzleMessageRow);
    },

    async deleteChatMessagesBefore(userId, cutoffIso, batchSize = config.database.sweepBatchSize) {
      const cutoff = asDate(cutoffIso);
      if (!cutoff) {
        return 0;
      }
      const where =
        userId === undefined
          ? lt(chatMessages.createdAt, cutoff)
          : and(eq(chatMessages.userId, userId), lt(chatMessages.createdAt, cutoff));
      // Fetch a bounded id page first: one short statement, no long-held locks.
      const ids = await db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(where)
        .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
        .limit(resolveListLimit(config, batchSize));
      if (ids.length === 0) {
        return 0;
      }
      await db.delete(chatMessages).where(
        inArray(
          chatMessages.id,
          ids.map((row) => row.id),
        ),
      );
      return ids.length;
    },

    async countChatMessagesBefore(userId, cutoffIso) {
      const cutoff = asDate(cutoffIso);
      if (!cutoff) {
        return 0;
      }
      const where =
        userId === undefined
          ? lt(chatMessages.createdAt, cutoff)
          : and(eq(chatMessages.userId, userId), lt(chatMessages.createdAt, cutoff));
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(chatMessages)
        .where(where);
      return Number(rows[0]?.count ?? 0);
    },

    async listCandidates(userId, query = {}) {
      const rows = await db
        .select()
        .from(candidates)
        .where(eq(candidates.userId, userId))
        .orderBy(asc(candidates.createdAt), asc(candidates.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleCandidateRow);
    },

    async getCandidate(userId, candidateId) {
      const rows = await db
        .select()
        .from(candidates)
        .where(and(eq(candidates.id, candidateId), eq(candidates.userId, userId)))
        .limit(1);
      return rows[0] ? drizzleCandidateRow(rows[0]) : undefined;
    },

    async insertCandidate(record) {
      await db.insert(candidates).values({
        id: record.id,
        userId: record.userId,
        fullName: record.fullName,
        email: record.email,
        rawResumeText: record.rawResumeText,
        metadata: record.metadata,
      });
    },

    async updateCandidateMetadata(userId, candidateId, metadata) {
      const rows = await db
        .update(candidates)
        .set({ metadata, updatedAt: new Date() })
        .where(and(eq(candidates.id, candidateId), eq(candidates.userId, userId)))
        .returning();
      return rows[0] ? drizzleCandidateRow(rows[0]) : undefined;
    },

    async listCandidatesCreatedSince(userId, cutoffIso, query = {}) {
      const cutoff = asDate(cutoffIso);
      if (!cutoff) {
        return [];
      }
      const filters: SQL[] = [eq(candidates.userId, userId), gte(candidates.createdAt, cutoff)];
      if (query.after !== undefined) {
        filters.push(sql`${candidates.id} > ${query.after}`);
      }
      const rows = await db
        .select()
        .from(candidates)
        .where(and(...filters))
        .orderBy(asc(candidates.createdAt), asc(candidates.id))
        .limit(resolveListLimit(config, query.limit));
      return rows.map(drizzleCandidateRow);
    },

    async clearRawResumeTextBefore(userId, cutoffIso, batchSize = config.database.sweepBatchSize) {
      const cutoff = asDate(cutoffIso);
      if (!cutoff) {
        return 0;
      }
      const where =
        userId === undefined
          ? and(lt(candidates.createdAt, cutoff), isNotNull(candidates.rawResumeText))
          : and(
              eq(candidates.userId, userId),
              lt(candidates.createdAt, cutoff),
              isNotNull(candidates.rawResumeText),
            );
      const ids = await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(where)
        .orderBy(asc(candidates.createdAt), asc(candidates.id))
        .limit(resolveListLimit(config, batchSize));
      if (ids.length === 0) {
        return 0;
      }
      await db
        .update(candidates)
        .set({ rawResumeText: null })
        .where(
          inArray(
            candidates.id,
            ids.map((row) => row.id),
          ),
        );
      return ids.length;
    },

    async countCandidatesBefore(userId, cutoffIso) {
      const cutoff = asDate(cutoffIso);
      if (!cutoff) {
        return 0;
      }
      const where =
        userId === undefined
          ? lt(candidates.createdAt, cutoff)
          : and(eq(candidates.userId, userId), lt(candidates.createdAt, cutoff));
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(candidates)
        .where(where);
      return Number(rows[0]?.count ?? 0);
    },

    async deleteCandidate(userId, candidateId) {
      await db
        .delete(candidates)
        .where(and(eq(candidates.id, candidateId), eq(candidates.userId, userId)));
    },

    async listJobs(userId, query = {}) {
      const rows = await db
        .select()
        .from(jobs)
        .where(eq(jobs.userId, userId))
        .orderBy(desc(jobs.createdAt), desc(jobs.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleJobRow);
    },

    async getJobStructured(userId, jobId) {
      const rows = await db
        .select({ jdStructured: jobs.jdStructured })
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.userId, userId)))
        .limit(1);
      return rows[0]?.jdStructured === undefined
        ? undefined
        : { jd_structured: rows[0].jdStructured };
    },

    async updateJobStructured(userId, jobId, jdStructured) {
      const rows = await db
        .update(jobs)
        .set({ jdStructured, updatedAt: new Date() })
        .where(and(eq(jobs.id, jobId), eq(jobs.userId, userId)))
        .returning();
      return rows[0] ? drizzleJobRow(rows[0]) : undefined;
    },

    async getPublicJobById(jobId) {
      const rows = await db
        .select({
          id: jobs.id,
          userId: jobs.userId,
          title: jobs.title,
          status: jobs.status,
          jdStructured: jobs.jdStructured,
        })
        .from(jobs)
        .where(eq(jobs.id, jobId))
        .limit(1);
      const row = rows[0];
      if (!row) {
        return undefined;
      }
      return {
        id: row.id,
        user_id: row.userId,
        title: row.title,
        status: row.status,
        jd_structured: row.jdStructured ?? null,
      };
    },

    async findSessionIdForJob(userId, jobId) {
      const rows = await db
        .select({ id: chatSessions.id })
        .from(chatSessions)
        .where(and(eq(chatSessions.userId, userId), eq(chatSessions.jobId, jobId)))
        .orderBy(desc(chatSessions.updatedAt), desc(chatSessions.createdAt))
        .limit(1);
      return rows[0]?.id;
    },

    async listApplications(userId, query = {}) {
      const rows = await db
        .select()
        .from(applications)
        .where(eq(applications.userId, userId))
        .orderBy(asc(applications.createdAt), asc(applications.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleApplicationRow);
    },

    async getApplicationForCandidate(userId, candidateId, jobId) {
      const filters: SQL[] = [
        eq(applications.userId, userId),
        eq(applications.candidateId, candidateId),
      ];
      if (jobId !== undefined) {
        filters.push(eq(applications.jobId, jobId));
      }
      const rows = await db
        .select()
        .from(applications)
        .where(and(...filters))
        .limit(1);
      return rows[0] ? drizzleApplicationRow(rows[0]) : undefined;
    },

    async listApplicationsForCandidate(userId, candidateId, query = {}) {
      const rows = await db
        .select()
        .from(applications)
        .where(and(eq(applications.userId, userId), eq(applications.candidateId, candidateId)))
        .orderBy(asc(applications.createdAt), asc(applications.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleApplicationRow);
    },

    async insertApplication(record) {
      await db.insert(applications).values({
        id: record.id,
        jobId: record.jobId,
        candidateId: record.candidateId,
        userId: record.userId,
        matchScore: record.matchScore,
        matchReasoning: record.matchReasoning,
        status: record.status,
      });
    },

    async updateApplication(userId, applicationId, patch) {
      const rows = await db
        .update(applications)
        .set(drizzleApplicationPatch(normalizePatch(patch)))
        .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
        .returning();
      return rows[0] ? drizzleApplicationRow(rows[0]) : undefined;
    },

    async updateApplicationStatusForCandidate(userId, candidateId, status) {
      await db
        .update(applications)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(applications.userId, userId), eq(applications.candidateId, candidateId)));
    },

    async deleteApplicationsForCandidate(userId, candidateId) {
      await db
        .delete(applications)
        .where(and(eq(applications.userId, userId), eq(applications.candidateId, candidateId)));
    },

    async listInterviews(userId, candidateIds, query = {}) {
      const filters: SQL[] = [eq(interviews.userId, userId)];
      if (candidateIds !== undefined) {
        if (candidateIds.length === 0) {
          return [];
        }
        filters.push(inArray(interviews.candidateId, [...candidateIds]));
      }
      const rows = await db
        .select()
        .from(interviews)
        .where(and(...filters))
        .orderBy(asc(interviews.scheduledAt), asc(interviews.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleInterviewRow);
    },

    async listInterviewsForCandidate(userId, candidateId, query = {}) {
      const rows = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.userId, userId), eq(interviews.candidateId, candidateId)))
        .orderBy(asc(interviews.scheduledAt), asc(interviews.id))
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      return rows.map(drizzleInterviewRow);
    },

    async deleteInterviewsForCandidate(userId, candidateId) {
      await db
        .delete(interviews)
        .where(and(eq(interviews.userId, userId), eq(interviews.candidateId, candidateId)));
    },

    async getInterview(userId, interviewId) {
      const rows = await db
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, interviewId), eq(interviews.userId, userId)))
        .limit(1);
      return rows[0] ? drizzleInterviewRow(rows[0]) : undefined;
    },

    async insertInterview(record) {
      const rows = await db
        .insert(interviews)
        .values({
          id: record.id,
          applicationId: record.applicationId,
          candidateId: record.candidateId,
          userId: record.userId,
          scheduledAt: record.scheduledAt,
          durationMinutes: record.durationMinutes,
          mode: record.mode,
          meetingLink: record.meetingLink,
          status: record.status,
          feedback: record.feedback,
        })
        .returning();
      const inserted = rows[0];
      if (!inserted) {
        throw new Error('Failed to insert interview record.');
      }
      return drizzleInterviewRow(inserted);
    },

    async updateInterview(userId, interviewId, patch) {
      const drizzlePatch: Record<string, unknown> = { updatedAt: new Date() };
      if (patch.scheduledAt !== undefined) drizzlePatch['scheduledAt'] = patch.scheduledAt;
      if (patch.durationMinutes !== undefined)
        drizzlePatch['durationMinutes'] = patch.durationMinutes;
      if (patch.mode !== undefined) drizzlePatch['mode'] = patch.mode;
      if (patch.meetingLink !== undefined) drizzlePatch['meetingLink'] = patch.meetingLink;
      if (patch.status !== undefined) drizzlePatch['status'] = patch.status;
      if (patch.feedback !== undefined) drizzlePatch['feedback'] = patch.feedback;

      const rows = await db
        .update(interviews)
        .set(drizzlePatch)
        .where(and(eq(interviews.id, interviewId), eq(interviews.userId, userId)))
        .returning();
      return rows[0] ? drizzleInterviewRow(rows[0]) : undefined;
    },

    async listSessionCandidates(sessionId) {
      const rows = await db
        .select({ candidateId: sessionCandidates.candidateId })
        .from(sessionCandidates)
        .where(eq(sessionCandidates.sessionId, sessionId));
      return rows.map((row) => row.candidateId);
    },

    async listSessionCandidatesForSessions(sessionIds) {
      if (sessionIds.length === 0) {
        return [];
      }
      const rows = await db
        .select()
        .from(sessionCandidates)
        .where(inArray(sessionCandidates.sessionId, [...sessionIds]));
      return rows.map((row) => ({
        session_id: row.sessionId,
        candidate_id: row.candidateId,
        created_at: toIsoString(row.createdAt),
      }));
    },

    async upsertSessionCandidate(sessionId, candidateId) {
      await db
        .insert(sessionCandidates)
        .values({ sessionId, candidateId })
        .onConflictDoNothing({
          target: [sessionCandidates.sessionId, sessionCandidates.candidateId],
        });
    },

    async upsertSessionCandidates(links) {
      if (links.length === 0) {
        return;
      }
      await db
        .insert(sessionCandidates)
        .values(links.map((link) => ({ sessionId: link.sessionId, candidateId: link.candidateId })))
        .onConflictDoNothing({
          target: [sessionCandidates.sessionId, sessionCandidates.candidateId],
        });
    },

    async deleteSessionCandidatesForSession(sessionId) {
      await db.delete(sessionCandidates).where(eq(sessionCandidates.sessionId, sessionId));
    },

    async deleteSessionCandidatesForCandidate(candidateId) {
      await db.delete(sessionCandidates).where(eq(sessionCandidates.candidateId, candidateId));
    },

    async deleteSessionCandidatesForUser(userId) {
      const sessionRows = await db
        .select({ id: chatSessions.id })
        .from(chatSessions)
        .where(eq(chatSessions.userId, userId));
      const candidateRows = await db
        .select({ id: candidates.id })
        .from(candidates)
        .where(eq(candidates.userId, userId));
      const sessionIds = sessionRows.map((row) => row.id);
      const candidateIds = candidateRows.map((row) => row.id);
      const filters: SQL[] = [];
      if (sessionIds.length > 0) {
        filters.push(inArray(sessionCandidates.sessionId, sessionIds));
      }
      if (candidateIds.length > 0) {
        filters.push(inArray(sessionCandidates.candidateId, candidateIds));
      }
      if (filters.length === 0) {
        return;
      }
      await db.delete(sessionCandidates).where(or(...filters));
    },

    async countResumeChunks(userId, candidateId) {
      const rows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(resumeChunks)
        .where(and(eq(resumeChunks.userId, userId), eq(resumeChunks.candidateId, candidateId)));
      return Number(rows[0]?.count ?? 0);
    },

    async deleteResumeChunksForCandidate(userId, candidateId) {
      await db
        .delete(resumeChunks)
        .where(and(eq(resumeChunks.userId, userId), eq(resumeChunks.candidateId, candidateId)));
    },

    async getUser(userId) {
      const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      return rows[0] ? drizzleUserRow(rows[0]) : undefined;
    },

    async listUserIds(query = {}) {
      const filters: SQL[] = [];
      if (query.after !== undefined) {
        filters.push(sql`${users.id} > ${query.after}`);
      }
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(filters.length > 0 ? and(...filters) : undefined)
        .orderBy(asc(users.id))
        .limit(resolveListLimit(config, query.limit));
      return rows.map((row) => row.id);
    },

    async updateUser(userId, patch) {
      const rows = await db
        .update(users)
        .set(drizzleUserPatch(normalizePatch(patch)))
        .where(eq(users.id, userId))
        .returning();
      return rows[0] ? drizzleUserRow(rows[0]) : undefined;
    },

    async deleteUser(userId) {
      await db.delete(users).where(eq(users.id, userId));
    },

    async purgeUserAccount(userId) {
      await bestEffort([
        () => db.delete(chatMessages).where(eq(chatMessages.userId, userId)),
        () => db.delete(interviews).where(eq(interviews.userId, userId)),
        () => db.delete(applications).where(eq(applications.userId, userId)),
        () => db.delete(resumeChunks).where(eq(resumeChunks.userId, userId)),
        () => db.delete(candidates).where(eq(candidates.userId, userId)),
        () => db.delete(chatSessions).where(eq(chatSessions.userId, userId)),
        () => db.delete(jobs).where(eq(jobs.userId, userId)),
        // Payment idempotency keys keep a user reference; erase with the account.
        () => db.delete(processedEvents).where(eq(processedEvents.userId, userId)),
        () => db.delete(users).where(eq(users.id, userId)),
      ]);
    },
  };
}

async function bestEffort(operations: ReadonlyArray<() => Promise<unknown>>): Promise<void> {
  for (const operation of operations) {
    try {
      await operation();
    } catch {
      // Python wraps each cascade step in try/except and always reports success.
    }
  }
}

// ─── SQLite fallback implementation ──────────────────────────────────────────

function sqliteRow(table: string, row: Record<string, unknown>): DbRow {
  switch (table) {
    case 'chat_sessions':
      return {
        id: row['id'],
        user_id: row['user_id'],
        job_id: row['job_id'] ?? null,
        title: row['title'],
        last_intent: row['last_intent'] ?? null,
        pending_confirmation: row['pending_confirmation'] ?? null,
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    case 'chat_messages':
      return {
        id: row['id'],
        session_id: row['session_id'],
        user_id: row['user_id'],
        role: row['role'],
        content: row['content'],
        metadata: row['metadata'] ?? null,
        created_at: toIsoString(row['created_at']),
      };
    case 'candidates':
      return {
        id: row['id'],
        user_id: row['user_id'],
        full_name: row['full_name'],
        email: row['email'] ?? null,
        phone: row['phone'] ?? null,
        resume_file_url: row['resume_file_url'] ?? null,
        raw_resume_text: row['raw_resume_text'] ?? null,
        metadata: row['metadata'] ?? {},
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    case 'jobs':
      return {
        id: row['id'],
        user_id: row['user_id'],
        title: row['title'],
        raw_jd: row['raw_jd'] ?? null,
        jd_structured: row['jd_structured'] ?? null,
        status: row['status'],
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    case 'applications':
      return {
        id: row['id'],
        job_id: row['job_id'],
        candidate_id: row['candidate_id'],
        user_id: row['user_id'],
        match_score: numericOrNull(row['match_score']),
        match_reasoning: row['match_reasoning'] ?? null,
        status: row['status'],
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    case 'interviews':
      return {
        id: row['id'],
        application_id: row['application_id'] ?? null,
        candidate_id: row['candidate_id'] ?? null,
        user_id: row['user_id'],
        scheduled_at: toIsoString(row['scheduled_at']),
        duration_minutes: row['duration_minutes'] ?? null,
        mode: row['mode'] ?? null,
        meeting_link: row['meeting_link'] ?? null,
        status: row['status'],
        feedback: row['feedback'] ?? null,
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    case 'users':
      return {
        id: row['id'],
        email: row['email'],
        full_name: row['full_name'] ?? null,
        avatar_url: row['avatar_url'] ?? null,
        phone: row['phone'] ?? null,
        company_name: row['company_name'] ?? null,
        company_website: row['company_website'] ?? null,
        role: row['role'],
        preferences: row['preferences'] ?? {},
        last_sign_in_at: toIsoString(row['last_sign_in_at']),
        credits_balance: numericOrNull(row['credits_balance']),
        created_at: toIsoString(row['created_at']),
        updated_at: toIsoString(row['updated_at']),
      };
    default:
      return { ...row };
  }
}

function sqliteRows(table: string, rows: Record<string, unknown>[]): DbRow[] {
  return rows.map((row) => sqliteRow(table, row));
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createSqliteWorkspaceQueryStore(
  db: FallbackDatabase,
  config: AppConfig = getConfig(),
): WorkspaceQueryStore {
  return {
    kind: 'sqlite_fallback',

    async ping() {
      db.table('chat_sessions').select('id').limit(1).execute();
    },

    async listSessions(userId, query = {}) {
      const rows = db
        .table('chat_sessions')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', true)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('chat_sessions', rows);
    },

    async getSession(userId, sessionId) {
      const rows = db
        .table('chat_sessions')
        .select('*')
        .eq('id', sessionId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('chat_sessions', rows[0]) : undefined;
    },

    async insertSession(record) {
      db.table('chat_sessions')
        .insert({
          id: record.id,
          user_id: record.userId,
          title: record.title,
          job_id: record.jobId ?? null,
        })
        .execute();
    },

    async updateSession(userId, sessionId, patch) {
      const update = { ...normalizePatch(patch), updated_at: nowIso() };
      const rows = db
        .table('chat_sessions')
        .update(update)
        .eq('id', sessionId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('chat_sessions', rows[0]) : undefined;
    },

    async deleteSession(userId, sessionId) {
      db.table('chat_sessions').delete().eq('id', sessionId).eq('user_id', userId).execute();
    },

    async resetWorkspace(userId) {
      await this.deleteSessionCandidatesForUser(userId);
      db.table('chat_messages').delete().eq('user_id', userId).execute();
      db.table('interviews').delete().eq('user_id', userId).execute();
      db.table('applications').delete().eq('user_id', userId).execute();
      db.table('resume_chunks').delete().eq('user_id', userId).execute();
      db.table('candidates').delete().eq('user_id', userId).execute();
      db.table('chat_sessions').delete().eq('user_id', userId).execute();
      db.table('jobs').delete().eq('user_id', userId).execute();
    },

    async insertChatMessage(record) {
      db.table('chat_messages')
        .insert({
          session_id: record.sessionId,
          user_id: record.userId,
          role: record.role,
          content: record.content,
          metadata: record.metadata ?? null,
        })
        .execute();
    },

    async listChatMessages(userId, sessionId, query = {}) {
      const builder = db
        .table('chat_messages')
        .select('*')
        .eq('session_id', sessionId)
        .eq('user_id', userId)
        .order('created_at', query.descending === true)
        .limit(resolveListLimit(config, query.limit));
      return sqliteRows('chat_messages', builder.execute().data as Record<string, unknown>[]);
    },

    async deleteChatMessagesBefore(userId, cutoffIso, batchSize = config.database.sweepBatchSize) {
      let selectBuilder = db
        .table('chat_messages')
        .select('id')
        .lt('created_at', cutoffIso)
        .order('created_at', false)
        .limit(resolveListLimit(config, batchSize));
      if (userId !== undefined) {
        selectBuilder = selectBuilder.eq('user_id', userId);
      }
      const ids = (selectBuilder.execute().data as Record<string, unknown>[]).map((row) =>
        String(row['id']),
      );
      if (ids.length === 0) {
        return 0;
      }
      db.table('chat_messages').delete().in('id', ids).execute();
      return ids.length;
    },

    async countChatMessagesBefore(userId, cutoffIso) {
      const builder = db.table('chat_messages').select('id').lt('created_at', cutoffIso);
      const scoped = userId === undefined ? builder : builder.eq('user_id', userId);
      return scoped.count();
    },

    async listCandidates(userId, query = {}) {
      const rows = db
        .table('candidates')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', false)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('candidates', rows);
    },

    async getCandidate(userId, candidateId) {
      const rows = db
        .table('candidates')
        .select('*')
        .eq('id', candidateId)
        .eq('user_id', userId)
        .limit(1)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('candidates', rows[0]) : undefined;
    },

    async insertCandidate(record) {
      db.table('candidates')
        .insert({
          id: record.id,
          user_id: record.userId,
          full_name: record.fullName,
          email: record.email,
          raw_resume_text: record.rawResumeText,
          metadata: record.metadata,
        })
        .execute();
    },

    async updateCandidateMetadata(userId, candidateId, metadata) {
      const rows = db
        .table('candidates')
        .update({ metadata, updated_at: nowIso() })
        .eq('id', candidateId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('candidates', rows[0]) : undefined;
    },

    async listCandidatesCreatedSince(userId, cutoffIso, query = {}) {
      let builder = db
        .table('candidates')
        .select('*')
        .eq('user_id', userId)
        .gte('created_at', cutoffIso)
        .order('created_at', false)
        .limit(resolveListLimit(config, query.limit));
      if (query.after !== undefined) {
        builder = builder.gt('id', query.after);
      }
      return sqliteRows('candidates', builder.execute().data as Record<string, unknown>[]);
    },

    async clearRawResumeTextBefore(userId, cutoffIso, batchSize = config.database.sweepBatchSize) {
      let selectBuilder = db
        .table('candidates')
        .select('id')
        .lt('created_at', cutoffIso)
        .notNull('raw_resume_text')
        .order('created_at', false)
        .limit(resolveListLimit(config, batchSize));
      if (userId !== undefined) {
        selectBuilder = selectBuilder.eq('user_id', userId);
      }
      const ids = (selectBuilder.execute().data as Record<string, unknown>[]).map((row) =>
        String(row['id']),
      );
      if (ids.length === 0) {
        return 0;
      }
      db.table('candidates').update({ raw_resume_text: null }).in('id', ids).execute();
      return ids.length;
    },

    async countCandidatesBefore(userId, cutoffIso) {
      let builder = db.table('candidates').select('id').lt('created_at', cutoffIso);
      if (userId !== undefined) {
        builder = builder.eq('user_id', userId);
      }
      return builder.count();
    },

    async deleteCandidate(userId, candidateId) {
      db.table('candidates').delete().eq('id', candidateId).eq('user_id', userId).execute();
    },

    async listJobs(userId, query = {}) {
      const rows = db
        .table('jobs')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', true)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('jobs', rows);
    },

    async getJobStructured(userId, jobId) {
      const rows = db
        .table('jobs')
        .select('jd_structured')
        .eq('id', jobId)
        .eq('user_id', userId)
        .limit(1)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? { jd_structured: rows[0]['jd_structured'] ?? null } : undefined;
    },

    async updateJobStructured(userId, jobId, jdStructured) {
      const rows = db
        .table('jobs')
        .update({ jd_structured: jdStructured, updated_at: nowIso() })
        .eq('id', jobId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('jobs', rows[0]) : undefined;
    },

    async getPublicJobById(jobId) {
      const rows = db
        .table('jobs')
        .select('id, user_id, title, status, jd_structured')
        .eq('id', jobId)
        .limit(1)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('jobs', rows[0]) : undefined;
    },

    async findSessionIdForJob(userId, jobId) {
      const rows = db
        .table('chat_sessions')
        .select('id')
        .eq('user_id', userId)
        .eq('job_id', jobId)
        .order('updated_at', true)
        .limit(1)
        .execute().data as Record<string, unknown>[];
      const id = rows[0]?.['id'];
      return typeof id === 'string' && id ? id : undefined;
    },

    async listApplications(userId, query = {}) {
      const rows = db
        .table('applications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', true)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('applications', rows);
    },

    async getApplicationForCandidate(userId, candidateId, jobId) {
      let builder = db
        .table('applications')
        .select('*')
        .eq('candidate_id', candidateId)
        .eq('user_id', userId);
      if (jobId !== undefined) {
        builder = builder.eq('job_id', jobId);
      }
      const rows = builder.limit(1).execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('applications', rows[0]) : undefined;
    },

    async listApplicationsForCandidate(userId, candidateId, query = {}) {
      const rows = db
        .table('applications')
        .select('*')
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .order('created_at', true)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('applications', rows);
    },

    async insertApplication(record) {
      db.table('applications')
        .insert({
          id: record.id,
          job_id: record.jobId,
          candidate_id: record.candidateId,
          user_id: record.userId,
          match_score: record.matchScore,
          match_reasoning: record.matchReasoning,
          status: record.status,
        })
        .execute();
    },

    async updateApplication(userId, applicationId, patch) {
      const rows = db
        .table('applications')
        .update({ ...normalizePatch(patch), updated_at: nowIso() })
        .eq('id', applicationId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('applications', rows[0]) : undefined;
    },

    async updateApplicationStatusForCandidate(userId, candidateId, status) {
      db.table('applications')
        .update({ status, updated_at: nowIso() })
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .execute();
    },

    async deleteApplicationsForCandidate(userId, candidateId) {
      db.table('applications')
        .delete()
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .execute();
    },

    async listInterviews(userId, candidateIds, query = {}) {
      if (candidateIds !== undefined && candidateIds.length === 0) {
        return [];
      }
      let builder = db
        .table('interviews')
        .select('*')
        .eq('user_id', userId)
        .order('scheduled_at', false)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset));
      if (candidateIds !== undefined) {
        builder = builder.in('candidate_id', candidateIds);
      }
      return sqliteRows('interviews', builder.execute().data as Record<string, unknown>[]);
    },

    async listInterviewsForCandidate(userId, candidateId, query = {}) {
      const rows = db
        .table('interviews')
        .select('*')
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .order('scheduled_at', false)
        .limit(resolveListLimit(config, query.limit))
        .offset(resolveListOffset(query.offset))
        .execute().data as Record<string, unknown>[];
      return sqliteRows('interviews', rows);
    },

    async deleteInterviewsForCandidate(userId, candidateId) {
      db.table('interviews')
        .delete()
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .execute();
    },

    async getInterview(userId, interviewId) {
      const rows = db
        .table('interviews')
        .select('*')
        .eq('id', interviewId)
        .eq('user_id', userId)
        .limit(1)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('interviews', rows[0]) : undefined;
    },

    async insertInterview(record) {
      const rows = db
        .table('interviews')
        .insert({
          id: record.id,
          application_id: record.applicationId,
          candidate_id: record.candidateId,
          user_id: record.userId,
          scheduled_at: record.scheduledAt?.toISOString() ?? null,
          duration_minutes: record.durationMinutes,
          mode: record.mode,
          meeting_link: record.meetingLink,
          status: record.status,
          feedback: record.feedback,
        })
        .execute().data as Record<string, unknown>[];
      return sqliteRow('interviews', rows[0] ?? { id: record.id });
    },

    async updateInterview(userId, interviewId, patch) {
      const sqlitePatch: Record<string, unknown> = { updated_at: nowIso() };
      if (patch.scheduledAt !== undefined) {
        sqlitePatch['scheduled_at'] = patch.scheduledAt?.toISOString() ?? null;
      }
      if (patch.durationMinutes !== undefined) {
        sqlitePatch['duration_minutes'] = patch.durationMinutes;
      }
      if (patch.mode !== undefined) sqlitePatch['mode'] = patch.mode;
      if (patch.meetingLink !== undefined) sqlitePatch['meeting_link'] = patch.meetingLink;
      if (patch.status !== undefined) sqlitePatch['status'] = patch.status;
      if (patch.feedback !== undefined) sqlitePatch['feedback'] = patch.feedback;

      const rows = db
        .table('interviews')
        .update(sqlitePatch)
        .eq('id', interviewId)
        .eq('user_id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('interviews', rows[0]) : undefined;
    },

    async listSessionCandidates(sessionId) {
      const rows = db
        .table('session_candidates')
        .select('candidate_id')
        .eq('session_id', sessionId)
        .execute().data as Record<string, unknown>[];
      return rows.map((row) => String(row['candidate_id']));
    },

    async listSessionCandidatesForSessions(sessionIds) {
      if (sessionIds.length === 0) {
        return [];
      }
      const rows = db.table('session_candidates').select('*').in('session_id', sessionIds).execute()
        .data as Record<string, unknown>[];
      return rows.map((row) => ({
        session_id: row['session_id'],
        candidate_id: row['candidate_id'],
        created_at: toIsoString(row['created_at']),
      }));
    },

    async upsertSessionCandidate(sessionId, candidateId) {
      db.table('session_candidates')
        .upsert({ session_id: sessionId, candidate_id: candidateId })
        .execute();
    },

    async upsertSessionCandidates(links) {
      if (links.length === 0) {
        return;
      }
      db.table('session_candidates')
        .upsert(
          links.map((link) => ({ session_id: link.sessionId, candidate_id: link.candidateId })),
          'session_id,candidate_id',
        )
        .execute();
    },

    async deleteSessionCandidatesForSession(sessionId) {
      db.table('session_candidates').delete().eq('session_id', sessionId).execute();
    },

    async deleteSessionCandidatesForCandidate(candidateId) {
      db.table('session_candidates').delete().eq('candidate_id', candidateId).execute();
    },

    async deleteSessionCandidatesForUser(userId) {
      const sessionIds = (
        db.table('chat_sessions').select('id').eq('user_id', userId).execute().data as Record<
          string,
          unknown
        >[]
      ).map((row) => String(row['id']));
      const candidateIds = (
        db.table('candidates').select('id').eq('user_id', userId).execute().data as Record<
          string,
          unknown
        >[]
      ).map((row) => String(row['id']));

      if (sessionIds.length > 0) {
        db.table('session_candidates').delete().in('session_id', sessionIds).execute();
      }
      if (candidateIds.length > 0) {
        db.table('session_candidates').delete().in('candidate_id', candidateIds).execute();
      }
    },

    async countResumeChunks(userId, candidateId) {
      return db
        .table('resume_chunks')
        .select('id')
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .count();
    },

    async deleteResumeChunksForCandidate(userId, candidateId) {
      db.table('resume_chunks')
        .delete()
        .eq('candidate_id', candidateId)
        .eq('user_id', userId)
        .execute();
    },

    async getUser(userId) {
      const rows = db.table('users').select('*').eq('id', userId).limit(1).execute().data as Record<
        string,
        unknown
      >[];
      return rows[0] ? sqliteRow('users', rows[0]) : undefined;
    },

    async listUserIds(query = {}) {
      let builder = db
        .table('users')
        .select('id')
        .order('id', false)
        .limit(resolveListLimit(config, query.limit));
      if (query.after !== undefined) {
        builder = builder.gt('id', query.after);
      }
      return builder
        .execute()
        .data.map((row) => String(row['id']))
        .filter((id) => id.length > 0);
    },

    async updateUser(userId, patch) {
      const rows = db
        .table('users')
        .update({ ...normalizePatch(patch), updated_at: nowIso() })
        .eq('id', userId)
        .execute().data as Record<string, unknown>[];
      return rows[0] ? sqliteRow('users', rows[0]) : undefined;
    },

    async deleteUser(userId) {
      db.table('users').delete().eq('id', userId).execute();
    },

    async purgeUserAccount(userId) {
      const operations: ReadonlyArray<() => void> = [
        () => db.table('chat_messages').delete().eq('user_id', userId).execute(),
        () => db.table('interviews').delete().eq('user_id', userId).execute(),
        () => db.table('applications').delete().eq('user_id', userId).execute(),
        () => db.table('resume_chunks').delete().eq('user_id', userId).execute(),
        () => db.table('candidates').delete().eq('user_id', userId).execute(),
        () => db.table('chat_sessions').delete().eq('user_id', userId).execute(),
        () => db.table('jobs').delete().eq('user_id', userId).execute(),
        () => db.table('credit_transactions').delete().eq('user_id', userId).execute(),
        () => db.table('payment_orders').delete().eq('user_id', userId).execute(),
        () => db.table('subscriptions').delete().eq('user_id', userId).execute(),
        () => db.table('processed_events').delete().eq('user_id', userId).execute(),
        () => db.table('users').delete().eq('id', userId).execute(),
      ];
      for (const operation of operations) {
        try {
          operation();
        } catch {
          // Best-effort, matching Python's per-table try/except.
        }
      }
    },
  };
}

export interface WorkspaceQueryStoreOptions {
  readonly config?: AppConfig;
  /** Explicit Drizzle handle (tests / scripts). */
  readonly db?: Database;
  /** Explicit SQLite fallback handle (tests). */
  readonly fallback?: FallbackDatabase;
  /**
   * Route PostgreSQL reads to `DATABASE_READ_URL` when configured. Only
   * analytics and report generation set this; any store that writes must use
   * the primary.
   */
  readonly readOnly?: boolean;
}

/**
 * Resolve the production store: PostgreSQL when `DATABASE_URL` is configured,
 * otherwise the local SQLite fallback. Selection is lazy, so constructing a
 * service never opens a connection.
 */
export function createWorkspaceQueryStore(
  options: WorkspaceQueryStoreOptions = {},
): WorkspaceQueryStore {
  const store = options.db
    ? createDrizzleWorkspaceQueryStore(options.db, options.config ?? getConfig())
    : options.fallback
      ? createSqliteWorkspaceQueryStore(options.fallback, options.config ?? getConfig())
      : (options.config ?? getConfig()).database.url
        ? createDrizzleWorkspaceQueryStore(
            options.readOnly ? getReadDb() : getDb(),
            options.config ?? getConfig(),
          )
        : createSqliteWorkspaceQueryStore(getFallbackDatabase(), options.config ?? getConfig());
  // Phase 24: every route-level query becomes a `db.query.*` span.
  return traceStoreMethods('db.query', store);
}

/** Exposed for services that need to mint identifiers exactly like Python. */
export function newId(): string {
  return randomUUID();
}
