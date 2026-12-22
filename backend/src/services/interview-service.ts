import { randomUUID } from 'node:crypto';

import type { AppConfig } from '../config/index.js';
import {
  createWorkspaceQueryStore,
  type DbRow,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import type { callLlm } from '../llm/router.js';
import {
  MAX_SCORECARDS_PER_INTERVIEW,
  parseStoredScorecards,
  type CreateInterviewRequest,
  type GeneratePrepKitRequest,
  type InterviewPrepKit,
  type InterviewScorecard,
  type InterviewScorecardInput,
  type ListInterviewsQuery,
  type SendInterviewInviteRequest,
  type UpdateInterviewRequest,
} from '../schemas/interviews.js';
import { computeScorecardCalibration } from './scorecard-calibration.js';
import { EVALUATION_QUOTA_MESSAGE, HttpError, InsufficientCreditsError } from '../types/errors.js';
import { createEmailService, type EmailService } from './email-service.js';
import { createEvaluationService, type EvaluationService } from './evaluation-service.js';
import {
  createPaymentService,
  PaymentValidationError,
  type PaymentService,
} from './payment-service.js';
import { buildInterviewIcs } from './ics-generator.js';
import { generateInterviewPrepKit } from './interview-prep-service.js';
import { asJsonObject } from './session-service.js';
import { toUuidStr } from './uuid-utils.js';

export interface InterviewServiceOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly emailService?: EmailService;
  readonly evaluationService?: EvaluationService;
  readonly paymentService?: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'>;
  readonly callLlmImpl?: typeof callLlm;
  readonly now?: () => Date;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
}

function parseFeedbackObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return { notes: raw };
    } catch {
      return { notes: raw };
    }
  }
  return {};
}

function parseIsoDateOrThrow(raw: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(422, 'scheduled_at must be a valid ISO-8601 date/time string.');
  }
  return parsed;
}

export class InterviewService {
  private readonly config: AppConfig | undefined;
  private store: WorkspaceQueryStore | undefined;
  private readonly emailService: EmailService | undefined;
  private readonly evaluationService: EvaluationService | undefined;
  private readonly paymentService: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'> | undefined;
  private readonly callLlmImpl: typeof callLlm | undefined;
  private readonly now: () => Date;

  constructor(options: InterviewServiceOptions = {}) {
    this.config = options.config;
    this.store = options.queryStore;
    this.emailService = options.emailService;
    this.evaluationService = options.evaluationService;
    this.paymentService = options.paymentService;
    this.callLlmImpl = options.callLlmImpl;
    this.now = options.now ?? (() => new Date());
  }

  private getPaymentService(): Pick<PaymentService, 'getUserCredits' | 'consumeCredits'> {
    if (this.paymentService) return this.paymentService;
    return createPaymentService(this.config === undefined ? {} : { config: this.config });
  }

  private async ensurePrepKitCredit(userId: string): Promise<void> {
    const credits = await this.getPaymentService().getUserCredits(userId);
    if (credits <= 0) {
      throw new InsufficientCreditsError(EVALUATION_QUOTA_MESSAGE);
    }
  }

  private async deductPrepKitCredit(userId: string, candidateName: string): Promise<number> {
    try {
      const result = await this.getPaymentService().consumeCredits(
        userId,
        1,
        `AI Interview Prep Kit: ${candidateName}`,
      );
      return result.credits_remaining;
    } catch (error) {
      if (error instanceof PaymentValidationError) {
        throw new InsufficientCreditsError(EVALUATION_QUOTA_MESSAGE);
      }
      return this.getPaymentService().getUserCredits(userId);
    }
  }

  private getStore(): WorkspaceQueryStore {
    this.store ??= createWorkspaceQueryStore(
      this.config === undefined ? {} : { config: this.config },
    );
    return this.store;
  }

  private getEmailService(): EmailService {
    if (this.emailService) return this.emailService;
    return createEmailService({
      ...(this.config === undefined ? {} : { config: this.config }),
      ...(this.paymentService && 'getPlans' in this.paymentService
        ? { paymentService: this.paymentService as PaymentService }
        : {}),
    });
  }

  private getEvaluationService(): EvaluationService {
    if (this.evaluationService) return this.evaluationService;
    return createEvaluationService({
      ...(this.config === undefined ? {} : { config: this.config }),
      queryStore: this.getStore(),
      now: this.now,
    });
  }

  private formatInterview(
    row: DbRow,
    candidateName = 'Candidate',
    candidateEmail: string | null = null,
  ): DbRow {
    const feedback = parseFeedbackObject(row['feedback']);
    const resolvedName =
      (typeof feedback['candidate_name'] === 'string' && feedback['candidate_name']) ||
      candidateName;
    const slot = typeof row['scheduled_at'] === 'string' ? row['scheduled_at'] : '';
    const roundTitle =
      typeof feedback['round_title'] === 'string' && feedback['round_title']
        ? feedback['round_title']
        : 'Interview Round';
    const notes = typeof feedback['notes'] === 'string' ? feedback['notes'] : '';
    const prepKit =
      typeof feedback['prep_kit'] === 'object' &&
      feedback['prep_kit'] !== null &&
      !Array.isArray(feedback['prep_kit'])
        ? feedback['prep_kit']
        : null;
    const inviteSentAt =
      typeof feedback['invite_sent_at'] === 'string' ? feedback['invite_sent_at'] : null;
    const scorecards = parseStoredScorecards(feedback['scorecards']);
    const calibration = computeScorecardCalibration(scorecards);

    return {
      id: row['id'],
      application_id: row['application_id'] ?? null,
      candidate_id: row['candidate_id'] ?? null,
      candidate_name: resolvedName,
      candidate_email: candidateEmail,
      slot,
      scheduled_at: slot || null,
      duration_minutes: typeof row['duration_minutes'] === 'number' ? row['duration_minutes'] : 45,
      mode: row['mode'] ?? 'video',
      meeting_link: row['meeting_link'] ?? null,
      status: row['status'] ?? 'scheduled',
      round_title: roundTitle,
      notes,
      prep_kit: prepKit,
      invite_sent_at: inviteSentAt,
      scorecards,
      calibration,
      booked_at:
        typeof feedback['booked_at'] === 'string' ? feedback['booked_at'] : row['created_at'] ?? null,
      feedback: JSON.stringify(feedback),
    };
  }

  private async resolvePrepContext(
    normUserId: string,
    candidateId: string,
    sessionId?: string | null,
  ) {
    const store = this.getStore();
    const normCandidateId = toUuidStr(candidateId);
    const candidate = await store.getCandidate(normUserId, normCandidateId);
    if (!candidate) {
      throw new HttpError(404, 'Candidate not found.');
    }

    const meta = asJsonObject(candidate['metadata']);
    let jdStructured: Record<string, unknown> = {};
    let sessionJobId: string | undefined;
    const targetSessionId =
      sessionId ?? (typeof meta['session_id'] === 'string' ? meta['session_id'] : null);
    if (targetSessionId) {
      const session = await store.getSession(normUserId, targetSessionId);
      const jobId = typeof session?.['job_id'] === 'string' ? session['job_id'] : null;
      if (jobId) {
        sessionJobId = jobId;
        const job = await store.getJobStructured(normUserId, jobId);
        jdStructured =
          job && 'jd_structured' in job ? asJsonObject(job['jd_structured']) : asJsonObject(job);
      }
    }
    const app = await store.getApplicationForCandidate(normUserId, normCandidateId, sessionJobId);
    const reasoning = app ? asJsonObject(app['match_reasoning']) : {};
    if (Object.keys(jdStructured).length === 0 && typeof app?.['job_id'] === 'string') {
      const job = await store.getJobStructured(normUserId, app['job_id']);
      jdStructured =
        job && 'jd_structured' in job ? asJsonObject(job['jd_structured']) : asJsonObject(job);
    }

    const rawNotes = Array.isArray(meta['recruiter_notes']) ? meta['recruiter_notes'] : [];
    const recruiterNotes = rawNotes
      .map((entry) =>
        typeof entry === 'object' && entry !== null && typeof (entry as DbRow)['content'] === 'string'
          ? String((entry as DbRow)['content'])
          : '',
      )
      .filter(Boolean);

    return {
      candidateRow: candidate,
      applicationRow: app,
      candidateContext: {
        name: String(candidate['full_name'] ?? 'Candidate'),
        headline: typeof meta['headline'] === 'string' ? meta['headline'] : null,
        experienceYears:
          typeof meta['experience_years'] === 'number' ? meta['experience_years'] : undefined,
        matchedSkills: stringList(reasoning['matched_skills'] ?? meta['matched_skills']),
        gaps: stringList(reasoning['gaps'] ?? meta['gaps']),
        redFlags: stringList(reasoning['red_flags'] ?? meta['red_flags']),
        skills: stringList(meta['skills']),
        workExperience: stringList(meta['work_experience']),
        recruiterNotes,
      },
      jobContext: {
        role: typeof jdStructured['role'] === 'string' ? jdStructured['role'] : null,
        requiredSkills: stringList(jdStructured['required_skills']),
        responsibilities: stringList(jdStructured['responsibilities']),
      },
    };
  }

  async listInterviews(userId: string, query: ListInterviewsQuery): Promise<DbRow[]> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    let candidateIds: string[] | undefined;

    if (query.candidate_id) {
      candidateIds = [toUuidStr(query.candidate_id)];
    } else if (query.session_id) {
      const links = await store.listSessionCandidates(query.session_id);
      const candidates = await store.listCandidates(normUserId);
      const set = new Set(links);
      for (const cand of candidates) {
        const meta = asJsonObject(cand['metadata']);
        const metaIds = Array.isArray(meta['session_ids']) ? meta['session_ids'] : [];
        if (
          typeof cand['id'] === 'string' &&
          (meta['session_id'] === query.session_id || metaIds.includes(query.session_id))
        ) {
          set.add(cand['id']);
        }
      }
      candidateIds = [...set];
    }

    const [rows, candidates] = await Promise.all([
      store.listInterviews(normUserId, candidateIds),
      store.listCandidates(normUserId),
    ]);
    const candMap = new Map<string, DbRow>();
    for (const cand of candidates) {
      if (typeof cand['id'] === 'string') candMap.set(cand['id'], cand);
    }

    return rows.map((row) => {
      const cid = typeof row['candidate_id'] === 'string' ? row['candidate_id'] : '';
      const cand = candMap.get(cid);
      return this.formatInterview(
        row,
        typeof cand?.['full_name'] === 'string' ? cand['full_name'] : 'Candidate',
        typeof cand?.['email'] === 'string' ? cand['email'] : null,
      );
    });
  }

  async createInterview(req: CreateInterviewRequest, userId: string): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const normCandidateId = toUuidStr(req.candidate_id);
    const scheduledAt = parseIsoDateOrThrow(req.scheduled_at);
    const nowIso = this.now().toISOString();

    const { candidateRow, applicationRow, candidateContext, jobContext } =
      await this.resolvePrepContext(normUserId, req.candidate_id, req.session_id);

    let prepKit: InterviewPrepKit | null = null;
    if (req.generate_prep_kit) {
      await this.ensurePrepKitCredit(userId);
      prepKit = await generateInterviewPrepKit({
        candidate: candidateContext,
        job: jobContext,
        roundTitle: req.round_title,
        durationMinutes: req.duration_minutes,
        ...(this.config === undefined ? {} : { config: this.config }),
        ...(this.callLlmImpl === undefined ? {} : { callLlmImpl: this.callLlmImpl }),
        now: this.now,
      });
      await this.deductPrepKitCredit(userId, candidateContext.name);
    }

    const feedback: Record<string, unknown> = {
      candidate_name: candidateContext.name,
      round_title: req.round_title,
      notes: req.notes ?? '',
      booked_at: nowIso,
      ...(prepKit ? { prep_kit: prepKit } : {}),
    };

    const inserted = await store.insertInterview({
      id: randomUUID(),
      applicationId: typeof applicationRow?.['id'] === 'string' ? applicationRow['id'] : null,
      candidateId: normCandidateId,
      userId: normUserId,
      scheduledAt,
      durationMinutes: req.duration_minutes,
      mode: req.mode,
      meetingLink: req.meeting_link ?? null,
      status: 'scheduled',
      feedback,
    });

    // Advance pipeline stage to `interview_scheduled` without burning credits.
    await this.getEvaluationService().updateStatus(
      req.candidate_id,
      {
        status: 'interview_scheduled',
        session_id: req.session_id ?? null,
        actor: 'human_recruiter',
      },
      userId,
    );

    const formatted = this.formatInterview(
      inserted,
      candidateContext.name,
      typeof candidateRow['email'] === 'string' ? candidateRow['email'] : null,
    );

    if (req.send_calendar_invite && typeof candidateRow['email'] === 'string' && candidateRow['email']) {
      try {
        await this.sendInvite(
          String(inserted['id']),
          { include_prep_summary: false },
          userId,
        );
      } catch (error) {
        formatted['invite_error'] = error instanceof Error ? error.message : String(error);
      }
    }

    return formatted;
  }

  async updateInterview(
    interviewId: string,
    req: UpdateInterviewRequest,
    userId: string,
  ): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const existing = await store.getInterview(normUserId, interviewId);
    if (!existing) {
      throw new HttpError(404, 'Interview not found.');
    }

    const feedback = parseFeedbackObject(existing['feedback']);
    if (req.round_title !== undefined) feedback['round_title'] = req.round_title;
    if (req.notes !== undefined) feedback['notes'] = req.notes;

    const updated = await store.updateInterview(normUserId, interviewId, {
      ...(req.scheduled_at !== undefined
        ? { scheduledAt: parseIsoDateOrThrow(req.scheduled_at) }
        : {}),
      ...(req.duration_minutes !== undefined ? { durationMinutes: req.duration_minutes } : {}),
      ...(req.mode !== undefined ? { mode: req.mode } : {}),
      ...(req.meeting_link !== undefined ? { meetingLink: req.meeting_link } : {}),
      ...(req.status !== undefined ? { status: req.status } : {}),
      feedback,
    });
    if (!updated) {
      throw new HttpError(404, 'Interview not found.');
    }

    const cid = typeof updated['candidate_id'] === 'string' ? updated['candidate_id'] : null;
    if (req.status === 'completed' && cid) {
      await this.getEvaluationService().updateStatus(
        cid,
        { status: 'interviewed', session_id: null, actor: 'human_recruiter' },
        userId,
      );
    }

    const cand = cid ? await store.getCandidate(normUserId, cid) : undefined;
    return this.formatInterview(
      updated,
      typeof cand?.['full_name'] === 'string' ? cand['full_name'] : 'Candidate',
      typeof cand?.['email'] === 'string' ? cand['email'] : null,
    );
  }

  async getScorecards(interviewId: string, userId: string): Promise<DbRow> {
    const store = this.getStore();
    const existing = await store.getInterview(toUuidStr(userId), interviewId);
    if (!existing) {
      throw new HttpError(404, 'Interview not found.');
    }
    const feedback = parseFeedbackObject(existing['feedback']);
    const scorecards = parseStoredScorecards(feedback['scorecards']);
    return {
      interview_id: interviewId,
      scorecards,
      calibration: computeScorecardCalibration(scorecards),
    };
  }

  async saveScorecard(
    interviewId: string,
    input: InterviewScorecardInput,
    userId: string,
  ): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const existing = await store.getInterview(normUserId, interviewId);
    if (!existing) {
      throw new HttpError(404, 'Interview not found.');
    }
    const feedback = parseFeedbackObject(existing['feedback']);
    const current = parseStoredScorecards(feedback['scorecards']);
    const nowIso = this.now().toISOString();
    const emailKey = input.interviewer_email.trim().toLowerCase();

    const prevIndex = current.findIndex(
      (card) => card.interviewer_email.trim().toLowerCase() === emailKey,
    );
    const saved: InterviewScorecard =
      prevIndex >= 0
        ? {
            ...current[prevIndex]!,
            interviewer_name: input.interviewer_name,
            decision: input.decision,
            ratings: { ...input.ratings },
            strengths: [...input.strengths],
            concerns: [...input.concerns],
            summary: input.summary,
            updated_at: nowIso,
          }
        : {
            id: randomUUID(),
            interviewer_name: input.interviewer_name,
            interviewer_email: input.interviewer_email.trim(),
            decision: input.decision,
            ratings: { ...input.ratings },
            strengths: [...input.strengths],
            concerns: [...input.concerns],
            summary: input.summary,
            submitted_at: nowIso,
            updated_at: nowIso,
          };

    const nextList =
      prevIndex >= 0
        ? current.map((item, idx) => (idx === prevIndex ? saved : item))
        : [saved, ...current].slice(0, MAX_SCORECARDS_PER_INTERVIEW);

    feedback['scorecards'] = nextList;
    await store.updateInterview(normUserId, interviewId, { feedback });

    return {
      status: 'saved',
      interview_id: interviewId,
      scorecard: saved,
      scorecards: nextList,
      calibration: computeScorecardCalibration(nextList),
    };
  }

  async deleteScorecard(
    interviewId: string,
    scorecardId: string,
    userId: string,
  ): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const existing = await store.getInterview(normUserId, interviewId);
    if (!existing) {
      throw new HttpError(404, 'Interview not found.');
    }
    const feedback = parseFeedbackObject(existing['feedback']);
    const current = parseStoredScorecards(feedback['scorecards']);
    const nextList = current.filter((card) => card.id !== scorecardId);
    if (nextList.length === current.length) {
      throw new HttpError(404, 'Scorecard not found.');
    }
    feedback['scorecards'] = nextList;
    await store.updateInterview(normUserId, interviewId, { feedback });

    return {
      status: 'deleted',
      interview_id: interviewId,
      scorecards: nextList,
      calibration: computeScorecardCalibration(nextList),
    };
  }

  async generateStandalonePrepKit(
    req: GeneratePrepKitRequest,
    userId: string,
  ): Promise<{ prep_kit: InterviewPrepKit; credits_remaining: number }> {
    const normUserId = toUuidStr(userId);
    const { candidateContext, jobContext } = await this.resolvePrepContext(
      normUserId,
      req.candidate_id,
      req.session_id,
    );
    await this.ensurePrepKitCredit(userId);
    const prepKit = await generateInterviewPrepKit({
      candidate: candidateContext,
      job: jobContext,
      roundTitle: req.round_title,
      durationMinutes: req.duration_minutes,
      ...(this.config === undefined ? {} : { config: this.config }),
      ...(this.callLlmImpl === undefined ? {} : { callLlmImpl: this.callLlmImpl }),
      now: this.now,
    });
    const creditsRemaining = await this.deductPrepKitCredit(userId, candidateContext.name);
    return { prep_kit: prepKit, credits_remaining: creditsRemaining };
  }

  async generatePrepKitForInterview(interviewId: string, userId: string): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const existing = await store.getInterview(normUserId, interviewId);
    if (!existing) {
      throw new HttpError(404, 'Interview not found.');
    }

    const cid = typeof existing['candidate_id'] === 'string' ? existing['candidate_id'] : null;
    if (!cid) {
      throw new HttpError(422, 'Interview is not linked to a candidate.');
    }

    const feedback = parseFeedbackObject(existing['feedback']);
    const roundTitle =
      typeof feedback['round_title'] === 'string' && feedback['round_title']
        ? feedback['round_title']
        : 'Technical Interview';
    const durationMinutes =
      typeof existing['duration_minutes'] === 'number' ? existing['duration_minutes'] : 45;

    const { candidateRow, candidateContext, jobContext } = await this.resolvePrepContext(
      normUserId,
      cid,
      null,
    );

    await this.ensurePrepKitCredit(userId);
    const prepKit = await generateInterviewPrepKit({
      candidate: candidateContext,
      job: jobContext,
      roundTitle,
      durationMinutes,
      ...(this.config === undefined ? {} : { config: this.config }),
      ...(this.callLlmImpl === undefined ? {} : { callLlmImpl: this.callLlmImpl }),
      now: this.now,
    });

    feedback['prep_kit'] = prepKit;
    const updated = await store.updateInterview(normUserId, interviewId, { feedback });
    const creditsRemaining = await this.deductPrepKitCredit(userId, candidateContext.name);

    return {
      status: 'success',
      prep_kit: prepKit,
      credits_remaining: creditsRemaining,
      interview: this.formatInterview(
        updated ?? existing,
        candidateContext.name,
        typeof candidateRow['email'] === 'string' ? candidateRow['email'] : null,
      ),
    };
  }

  async buildIcsForInterview(
    interviewId: string,
    userId: string,
    includePrepSummary = false,
  ): Promise<{ filename: string; ics: string; interview: DbRow }> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const row = await store.getInterview(normUserId, interviewId);
    if (!row) {
      throw new HttpError(404, 'Interview not found.');
    }

    const cid = typeof row['candidate_id'] === 'string' ? row['candidate_id'] : null;
    const [cand, recruiter] = await Promise.all([
      cid ? store.getCandidate(normUserId, cid) : Promise.resolve(undefined),
      store.getUser(normUserId).catch(() => undefined),
    ]);

    const candidateName =
      typeof cand?.['full_name'] === 'string' ? cand['full_name'] : 'Candidate';
    const candidateEmail = typeof cand?.['email'] === 'string' ? cand['email'] : null;
    const formatted = this.formatInterview(row, candidateName, candidateEmail);

    const scheduledAtRaw = row['scheduled_at'];
    const startAt =
      typeof scheduledAtRaw === 'string' && scheduledAtRaw
        ? new Date(scheduledAtRaw)
        : this.now();
    if (Number.isNaN(startAt.getTime())) {
      throw new HttpError(422, 'Interview does not have a valid scheduled timestamp.');
    }

    const roundTitle = String(formatted['round_title'] ?? 'Interview Round');
    const meetingLink =
      typeof formatted['meeting_link'] === 'string' ? formatted['meeting_link'] : null;
    const notes = typeof formatted['notes'] === 'string' ? formatted['notes'] : '';

    const descriptionLines = [
      `Round: ${roundTitle} (${formatted['mode']})`,
      ...(meetingLink ? [`Meeting Link: ${meetingLink}`] : []),
      ...(notes ? [`Notes: ${notes}`] : []),
    ];

    if (includePrepSummary && formatted['prep_kit']) {
      const kit = formatted['prep_kit'] as InterviewPrepKit;
      descriptionLines.push('', `Focus Areas: ${kit.focus_areas.join(' | ')}`);
    }

    const ics = buildInterviewIcs({
      uid: String(row['id'] ?? interviewId),
      summary: `${roundTitle} — ${candidateName}`,
      description: descriptionLines.join('\n'),
      startAt,
      durationMinutes: Number(formatted['duration_minutes'] ?? 45),
      location: meetingLink ?? String(formatted['mode'] ?? 'video'),
      organizerEmail:
        typeof recruiter?.['email'] === 'string'
          ? recruiter['email']
          : this.config?.smtp.sender ?? null,
      organizerName:
        typeof recruiter?.['full_name'] === 'string' ? recruiter['full_name'] : 'RecruitAI',
      attendeeEmail: candidateEmail,
      attendeeName: candidateName,
      now: this.now(),
    });

    const slug = candidateName
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-|-$/g, '') || 'interview';

    return {
      filename: `interview-${slug}.ics`,
      ics,
      interview: formatted,
    };
  }

  async sendInvite(
    interviewId: string,
    req: SendInterviewInviteRequest,
    userId: string,
  ): Promise<DbRow> {
    const store = this.getStore();
    const normUserId = toUuidStr(userId);
    const { filename, ics, interview } = await this.buildIcsForInterview(
      interviewId,
      userId,
      req.include_prep_summary ?? false,
    );

    const recipientEmail =
      req.recipient_email ??
      (typeof interview['candidate_email'] === 'string' ? interview['candidate_email'] : '');
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new HttpError(422, 'Candidate email is required to send a calendar invite.');
    }

    const slotIso = String(interview['scheduled_at'] ?? '');
    const slotText = slotIso ? new Date(slotIso).toUTCString() : 'TBD';
    const roundTitle = String(interview['round_title'] ?? 'Interview');
    const candidateName = String(interview['candidate_name'] ?? 'Candidate');
    const meetingLink =
      typeof interview['meeting_link'] === 'string' ? interview['meeting_link'] : null;

    const subject = req.subject?.trim() || `Interview Invitation: ${roundTitle}`;
    const body =
      req.message?.trim() ||
      `Hi ${candidateName},\n\n` +
        `We are excited to invite you to your ${roundTitle}.\n` +
        `When: ${slotText}\n` +
        `Duration: ${interview['duration_minutes']} minutes\n` +
        (meetingLink ? `Meeting Link: ${meetingLink}\n` : '') +
        `\nA calendar invite (.ics) is attached to this email.\n\nBest regards,\nThe Recruiting Team`;

    const emailResult = await this.getEmailService().sendEmail(
      {
        recipient_email: recipientEmail,
        email_draft: null,
        subject,
        body,
        candidate_id:
          typeof interview['candidate_id'] === 'string' ? interview['candidate_id'] : null,
        template_id: 'interview_ics_invite',
      },
      userId,
      [
        {
          filename,
          content: ics,
          contentType: 'text/calendar; charset=utf-8; method=REQUEST',
        },
      ],
    );

    const existingRow = await store.getInterview(normUserId, interviewId);
    if (existingRow) {
      const fb = parseFeedbackObject(existingRow['feedback']);
      fb['invite_sent_at'] = this.now().toISOString();
      await store.updateInterview(normUserId, interviewId, { feedback: fb });
    }

    return {
      status: 'success',
      dispatch: emailResult,
      ics_filename: filename,
    };
  }
}

export function createInterviewService(options: InterviewServiceOptions = {}): InterviewService {
  return new InterviewService(options);
}
