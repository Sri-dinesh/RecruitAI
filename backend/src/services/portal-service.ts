import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import type { AppConfig } from '../config/index.js';
import {
  createWorkspaceQueryStore,
  type DbRow,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import type { Candidate } from '../schemas/candidate.js';
import type { UploadedResumeFile } from '../schemas/ingest.js';
import { jobDescriptionSchema } from '../schemas/jd.js';
import {
  MAX_PUBLIC_RESUME_SIZE_BYTES,
  parseStoredPortalConfig,
  type PortalConfigUpdate,
  type PublicApplicationForm,
  type ScreeningAnswer,
  type ScreeningQuestion,
  type StoredPortalConfig,
} from '../schemas/portal.js';
import { createLogger } from '../telemetry/logger.js';
import { HttpError } from '../types/errors.js';
import { sendEmailDraft, type SendEmailDraftOptions } from '../tools/email-tool.js';
import { parseDocument } from './document-parser.js';
import {
  computeResumeHash,
  createIngestionService,
  resolveFilenameAndExtension,
  type IngestionService,
} from './ingestion-service.js';
import {
  createPaymentService,
  PaymentValidationError,
  type PaymentService,
} from './payment-service.js';
import { parseStructuredResume } from './resume-parser.js';
import { asJsonObject } from './session-service.js';

const logger = createLogger('recruitai.portal');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_RESUME_EXTENSIONS: ReadonlySet<string> = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.txt',
  '.text',
]);

export interface PortalServiceOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly ingestionService?: IngestionService;
  readonly paymentService?: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'>;
  readonly parseDocumentImpl?: typeof parseDocument;
  readonly parseResumeImpl?: (rawText: string, filename: string) => Promise<Candidate>;
  readonly sendEmailImpl?: (
    emailDraft: string,
    recipientEmail: string,
    options?: SendEmailDraftOptions,
  ) => Promise<string>;
  readonly now?: () => Date;
}

function generateShareToken(): string {
  return randomBytes(16).toString('base64url');
}

function verifyPortalToken(expected: string | null, provided: string | undefined): boolean {
  if (!expected || !provided) {
    return false;
  }
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided.trim(), 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function buildApplyPath(jobId: string, token: string | null): string | null {
  return token ? `/apply/${jobId}?k=${encodeURIComponent(token)}` : null;
}

function validateAndFormatAnswers(
  questions: readonly ScreeningQuestion[],
  rawJson: string | undefined,
): ScreeningAnswer[] {
  if (questions.length === 0) {
    return [];
  }
  let parsedMap: Record<string, unknown> = {};
  if (rawJson && rawJson.trim()) {
    try {
      const decoded = JSON.parse(rawJson) as unknown;
      if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        parsedMap = decoded as Record<string, unknown>;
      } else {
        throw new HttpError(400, 'Invalid screening answers format.');
      }
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      throw new HttpError(400, 'Invalid screening answers JSON.');
    }
  }

  const answers: ScreeningAnswer[] = [];
  for (const question of questions) {
    const rawVal = parsedMap[question.id];
    const textVal =
      typeof rawVal === 'string'
        ? rawVal.trim()
        : typeof rawVal === 'number' || typeof rawVal === 'boolean'
          ? String(rawVal)
          : '';

    if (question.required && !textVal) {
      throw new HttpError(400, `Please answer the required question: "${question.prompt}"`);
    }
    if (!textVal) {
      continue;
    }
    if (question.type === 'number' && !Number.isFinite(Number(textVal))) {
      throw new HttpError(400, `Please enter a valid number for: "${question.prompt}"`);
    }
    if (question.type === 'yes_no') {
      const normalized = textVal.toLowerCase();
      if (normalized !== 'yes' && normalized !== 'no') {
        throw new HttpError(400, `Please select Yes or No for: "${question.prompt}"`);
      }
    }

    answers.push({
      question_id: question.id,
      prompt: question.prompt,
      type: question.type,
      answer: textVal.slice(0, 1000),
    });
  }
  return answers;
}

function buildFallbackCandidate(form: PublicApplicationForm, rawText: string): Candidate {
  return {
    candidate_id: '',
    name: form.name,
    raw_text: rawText,
    match_score: null,
    matched_skills: null,
    gaps: null,
    experience_years: null,
    red_flags: null,
    email: form.email,
    phone: form.phone || null,
    location: form.location || null,
    headline: null,
    summary: null,
    skills: [],
    work_experience: [],
    education: [],
    certifications: [],
    links: form.linkedin_url ? [form.linkedin_url] : [],
    languages: [],
    consent_at: null,
    consent_version: '1.0',
    source: 'public_portal',
  };
}

function buildConfirmationEmailDraft(
  applicantName: string,
  role: string,
  companyName: string,
  referenceId: string,
): string {
  return (
    `Subject: Application Received — ${role} at ${companyName}\n\n` +
    `Hi ${applicantName},\n\n` +
    `Thank you for applying for the ${role} position at ${companyName}.\n` +
    `We have received your resume and screening details (Reference: ${referenceId}).\n\n` +
    `Our hiring team will review your application carefully and reach out if there is a fit for next steps.\n\n` +
    `Best regards,\n${companyName} Hiring Team`
  );
}

export class PortalService {
  private readonly config: AppConfig | undefined;
  private store: WorkspaceQueryStore | undefined;
  private ingestion: IngestionService | undefined;
  private payment: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'> | undefined;
  private readonly parseDocumentImpl: typeof parseDocument;
  private readonly parseResumeImpl: (rawText: string, filename: string) => Promise<Candidate>;
  private readonly sendEmailImpl: (
    emailDraft: string,
    recipientEmail: string,
    options?: SendEmailDraftOptions,
  ) => Promise<string>;
  private readonly now: () => Date;

  constructor(options: PortalServiceOptions = {}) {
    this.config = options.config;
    this.store = options.queryStore;
    this.ingestion = options.ingestionService;
    this.payment = options.paymentService;
    this.parseDocumentImpl = options.parseDocumentImpl ?? parseDocument;
    this.parseResumeImpl = options.parseResumeImpl ?? parseStructuredResume;
    this.sendEmailImpl = options.sendEmailImpl ?? sendEmailDraft;
    this.now = options.now ?? (() => new Date());
  }

  private getStore(): WorkspaceQueryStore {
    this.store ??= createWorkspaceQueryStore(
      this.config === undefined ? {} : { config: this.config },
    );
    return this.store;
  }

  private getIngestion(): IngestionService {
    this.ingestion ??= createIngestionService(
      this.config === undefined ? {} : { config: this.config },
    );
    return this.ingestion;
  }

  private getPayment(): Pick<PaymentService, 'getUserCredits' | 'consumeCredits'> {
    this.payment ??= createPaymentService(this.config === undefined ? {} : { config: this.config });
    return this.payment;
  }

  private async resolveOwnedSessionJob(
    userId: string,
    sessionId: string,
  ): Promise<{
    jobId: string;
    jdRaw: Record<string, unknown>;
    role: string;
    portal: StoredPortalConfig;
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
    const portal = parseStoredPortalConfig(jdRaw['public_portal']);
    return { jobId, jdRaw, role: jd.role, portal };
  }

  private async countPortalApplicants(userId: string, jobId: string): Promise<number> {
    const store = this.getStore();
    const applications = await store.listApplications(userId);
    const jobCandidateIds = new Set(
      applications
        .filter((app) => app['job_id'] === jobId && typeof app['candidate_id'] === 'string')
        .map((app) => String(app['candidate_id'])),
    );
    if (jobCandidateIds.size === 0) {
      return 0;
    }
    const candidates = await store.listCandidates(userId);
    let count = 0;
    for (const row of candidates) {
      const id = row['id'];
      if (typeof id !== 'string' || !jobCandidateIds.has(id)) {
        continue;
      }
      const meta = asJsonObject(row['metadata']);
      if (meta['source'] === 'public_portal') {
        count += 1;
      }
    }
    return count;
  }

  async getPortalConfig(userId: string, sessionId: string): Promise<DbRow> {
    const { jobId, role, portal } = await this.resolveOwnedSessionJob(userId, sessionId);
    const applicantCount = await this.countPortalApplicants(userId, jobId);
    return {
      session_id: sessionId,
      job_id: jobId,
      role,
      enabled: portal.enabled,
      token: portal.token,
      apply_path: portal.enabled ? buildApplyPath(jobId, portal.token) : null,
      headline: portal.headline,
      send_confirmation_email: portal.send_confirmation_email,
      custom_questions: portal.custom_questions,
      portal_applicant_count: applicantCount,
      updated_at: portal.updated_at,
    };
  }

  async updatePortalConfig(
    userId: string,
    sessionId: string,
    input: PortalConfigUpdate,
  ): Promise<DbRow> {
    const store = this.getStore();
    const { jobId, jdRaw, role, portal } = await this.resolveOwnedSessionJob(userId, sessionId);
    const token = portal.token ?? (input.enabled ? generateShareToken() : null);
    const nowIso = this.now().toISOString();

    const nextPortal: StoredPortalConfig = {
      enabled: input.enabled,
      token,
      headline: input.headline?.trim() ? input.headline.trim() : null,
      send_confirmation_email: input.send_confirmation_email,
      custom_questions: input.custom_questions,
      updated_at: nowIso,
    };

    await store.updateJobStructured(userId, jobId, {
      ...jdRaw,
      public_portal: nextPortal,
    });

    const applicantCount = await this.countPortalApplicants(userId, jobId);
    return {
      session_id: sessionId,
      job_id: jobId,
      role,
      enabled: nextPortal.enabled,
      token: nextPortal.token,
      apply_path: nextPortal.enabled ? buildApplyPath(jobId, nextPortal.token) : null,
      headline: nextPortal.headline,
      send_confirmation_email: nextPortal.send_confirmation_email,
      custom_questions: nextPortal.custom_questions,
      portal_applicant_count: applicantCount,
      updated_at: nowIso,
    };
  }

  async rotatePortalToken(userId: string, sessionId: string): Promise<DbRow> {
    const store = this.getStore();
    const { jobId, jdRaw, role, portal } = await this.resolveOwnedSessionJob(userId, sessionId);
    const nowIso = this.now().toISOString();
    const nextToken = generateShareToken();

    const nextPortal: StoredPortalConfig = {
      ...portal,
      token: nextToken,
      updated_at: nowIso,
    };
    await store.updateJobStructured(userId, jobId, {
      ...jdRaw,
      public_portal: nextPortal,
    });

    const applicantCount = await this.countPortalApplicants(userId, jobId);
    return {
      session_id: sessionId,
      job_id: jobId,
      role,
      enabled: nextPortal.enabled,
      token: nextPortal.token,
      apply_path: nextPortal.enabled ? buildApplyPath(jobId, nextPortal.token) : null,
      headline: nextPortal.headline,
      send_confirmation_email: nextPortal.send_confirmation_email,
      custom_questions: nextPortal.custom_questions,
      portal_applicant_count: applicantCount,
      updated_at: nowIso,
    };
  }

  private async resolvePublicActiveJob(
    jobId: string,
    providedToken: string | undefined,
  ): Promise<{
    jobId: string;
    ownerUserId: string;
    jd: ReturnType<typeof jobDescriptionSchema.parse>;
    portal: StoredPortalConfig;
  }> {
    if (!UUID_RE.test(jobId)) {
      throw new HttpError(404, 'Job posting not found.');
    }
    const store = this.getStore();
    const jobRow = await store.getPublicJobById(jobId);
    if (!jobRow) {
      throw new HttpError(404, 'Job posting not found.');
    }
    const status = String(jobRow['status'] ?? '');
    const jdRaw = asJsonObject(jobRow['jd_structured']);
    const portal = parseStoredPortalConfig(jdRaw['public_portal']);
    if (status !== 'active' || !portal.enabled || !portal.token) {
      throw new HttpError(404, 'This job posting is not accepting public applications.');
    }
    if (!verifyPortalToken(portal.token, providedToken)) {
      throw new HttpError(403, 'This application link is invalid or has expired.');
    }
    const ownerUserId = jobRow['user_id'];
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      throw new HttpError(404, 'Job posting not found.');
    }
    const jd = jobDescriptionSchema.parse(jdRaw);
    return { jobId, ownerUserId, jd, portal };
  }

  /** Strictly sanitized public job details — never leaks rubric/knockout/tenant internals. */
  async getPublicJob(jobId: string, providedToken: string | undefined): Promise<DbRow> {
    const { jd, portal } = await this.resolvePublicActiveJob(jobId, providedToken);
    return {
      job_id: jobId,
      role: portal.headline || jd.role,
      company_name: jd.company_name || 'Hiring Team',
      department: jd.department || null,
      location: jd.location || 'Remote / Hybrid',
      employment_type: jd.employment_type || 'Full-time',
      salary_range: jd.salary_range || null,
      experience_years: jd.experience_years ?? 0,
      required_skills: jd.required_skills ?? [],
      summary: jd.summary || null,
      responsibilities: jd.responsibilities ?? [],
      qualifications: jd.qualifications ?? [],
      benefits: jd.benefits ?? [],
      custom_questions: portal.custom_questions,
      accepting_applications: true,
    };
  }

  async submitPublicApplication(
    jobId: string,
    form: PublicApplicationForm,
    queryToken: string | undefined,
    file: UploadedResumeFile | undefined,
  ): Promise<DbRow> {
    const submittedAt = this.now().toISOString();
    const applicationRef = `APP-${randomUUID().slice(0, 8).toUpperCase()}`;

    // Honeypot short-circuit: silently pretend submission succeeded without DB writes or credit burn.
    if (form.website && form.website.trim().length > 0) {
      return {
        status: 'received',
        application_ref: applicationRef,
        role: 'Position',
        company_name: 'Hiring Team',
        submitted_at: submittedAt,
        confirmation_email_sent: false,
      };
    }

    const token = form.token || queryToken;
    const { ownerUserId, jd, portal } = await this.resolvePublicActiveJob(jobId, token);
    const screeningAnswers = validateAndFormatAnswers(portal.custom_questions, form.answers_json);

    if (!file) {
      throw new HttpError(400, 'Please attach your resume (PDF, DOCX, or TXT).');
    }
    if (file.sizeExceeded || file.buffer.length > MAX_PUBLIC_RESUME_SIZE_BYTES) {
      throw new HttpError(400, 'Resume file exceeds the maximum allowed size of 10 MB.');
    }

    const { filename, extension } = resolveFilenameAndExtension(
      file.originalname || 'resume.pdf',
      file.mimetype || '',
      file.buffer,
    );
    if (!PUBLIC_RESUME_EXTENSIONS.has(extension)) {
      throw new HttpError(400, 'Unsupported file format. Please upload a PDF, DOCX, or TXT file.');
    }

    // Fail-safe credit check: never expose owner billing state to external applicants.
    const payment = this.getPayment();
    const ownerCredits = await payment.getUserCredits(ownerUserId);
    if (ownerCredits <= 0) {
      throw new HttpError(
        503,
        'This position is temporarily paused for new submissions. Please check back shortly.',
      );
    }

    let rawText: string;
    try {
      rawText = await this.parseDocumentImpl(file.buffer, filename);
    } catch (error) {
      logger.warn(`[portal] Document parse failed for ${filename}: ${String(error)}`);
      throw new HttpError(400, 'Could not read the uploaded resume file. Please try another file.');
    }
    if (!rawText || rawText.trim().length < 10) {
      throw new HttpError(
        400,
        'We could not extract readable text from your resume. Please upload a text-based PDF, DOCX, or TXT.',
      );
    }

    let candidate: Candidate;
    try {
      candidate = await this.parseResumeImpl(rawText, filename);
    } catch (error) {
      logger.warn(`[portal] Resume structuring fallback triggered: ${String(error)}`);
      candidate = buildFallbackCandidate(form, rawText);
    }

    candidate.name = form.name;
    candidate.email = form.email;
    candidate.raw_text = rawText;
    if (form.phone) candidate.phone = form.phone;
    if (form.location) candidate.location = form.location;
    if (form.linkedin_url) {
      candidate.links = [...new Set([...(candidate.links ?? []), form.linkedin_url])];
    }
    candidate.consent_at = submittedAt;
    candidate.consent_version = '1.0';
    candidate.source = 'public_portal';

    // Detect duplicate submission for this job before ingesting so double-clicks
    // or re-uploads never burn an extra recruiter credit or send duplicate emails.
    const store = this.getStore();
    const incomingHash = computeResumeHash(rawText);
    const normalizedEmail = form.email.trim().toLowerCase();
    let existingCandidateId: string | undefined;
    let existingApplicationRef: string | undefined;
    const ownerCandidates = await store.listCandidates(ownerUserId);
    const matchedCandidate = ownerCandidates.find((row) => {
      const meta = asJsonObject(row['metadata']);
      if (incomingHash && meta['resume_hash'] === incomingHash) return true;
      const rowEmail = typeof row['email'] === 'string' ? row['email'].trim().toLowerCase() : '';
      return Boolean(rowEmail && rowEmail === normalizedEmail);
    });
    if (matchedCandidate && typeof matchedCandidate['id'] === 'string') {
      const existingApp = await store.getApplicationForCandidate(
        ownerUserId,
        matchedCandidate['id'],
        jobId,
      );
      if (existingApp) {
        existingCandidateId = matchedCandidate['id'];
        const reasoning = asJsonObject(existingApp['match_reasoning']);
        const meta = asJsonObject(matchedCandidate['metadata']);
        if (typeof reasoning['application_ref'] === 'string' && reasoning['application_ref']) {
          existingApplicationRef = reasoning['application_ref'];
        } else if (typeof meta['application_ref'] === 'string' && meta['application_ref']) {
          existingApplicationRef = meta['application_ref'];
        }
      }
    }

    const roleLabel = portal.headline || jd.role || 'Open Position';
    const companyName = jd.company_name || 'Hiring Team';

    if (existingCandidateId) {
      return {
        status: 'received',
        application_ref: existingApplicationRef ?? applicationRef,
        role: roleLabel,
        company_name: companyName,
        submitted_at: submittedAt,
        confirmation_email_sent: false,
      };
    }

    const sessionId = await store.findSessionIdForJob(ownerUserId, jobId);
    const ingestion = this.getIngestion();
    const ingested = await ingestion.ingestCandidateObject(
      candidate,
      ownerUserId,
      sessionId ?? null,
    );

    // Persist portal-specific fields per job (so applying to Job B never wipes Job A's answers).
    try {
      const [savedRow, savedApp] = await Promise.all([
        store.getCandidate(ownerUserId, ingested.candidate_id),
        store.getApplicationForCandidate(ownerUserId, ingested.candidate_id, jobId),
      ]);
      if (savedApp && typeof savedApp['id'] === 'string') {
        const reasoning = asJsonObject(savedApp['match_reasoning']);
        reasoning['screening_answers'] = screeningAnswers;
        reasoning['application_ref'] = applicationRef;
        await store.updateApplication(ownerUserId, savedApp['id'], {
          match_reasoning: reasoning,
        });
      }
      if (savedRow) {
        const meta = asJsonObject(savedRow['metadata']);
        meta['source'] = 'public_portal';
        meta['consent_at'] = submittedAt;
        meta['consent_version'] = '1.0';
        meta['application_ref'] = applicationRef;
        meta['screening_answers'] = screeningAnswers;
        if (form.linkedin_url) {
          meta['linkedin_url'] = form.linkedin_url;
        }
        if (form.location && !meta['location']) {
          meta['location'] = form.location;
        }
        await store.updateCandidateMetadata(ownerUserId, ingested.candidate_id, meta);
      }
    } catch (error) {
      logger.warn(`[portal] Non-fatal metadata enrichment warning: ${String(error)}`);
    }

    // Bill 1 screening credit to the job owner.
    try {
      await payment.consumeCredits(
        ownerUserId,
        1,
        `Public portal application: ${form.name} (${roleLabel})`,
      );
    } catch (error) {
      if (error instanceof PaymentValidationError) {
        // Concurrent request spent the last credit while ingesting; roll back the unpaid record.
        try {
          await store.deleteSessionCandidatesForCandidate(ingested.candidate_id);
          await store.deleteApplicationsForCandidate(ownerUserId, ingested.candidate_id);
          await store.deleteResumeChunksForCandidate(ownerUserId, ingested.candidate_id);
          await store.deleteCandidate(ownerUserId, ingested.candidate_id);
        } catch (cleanupError) {
          logger.warn(
            `[portal] Cleanup notice after credit race for ${ingested.candidate_id}: ${String(cleanupError)}`,
          );
        }
        throw new HttpError(
          503,
          'This position is temporarily paused for new submissions. Please check back shortly.',
        );
      }
      logger.warn(`[portal] Credit consumption warning for owner ${ownerUserId}: ${String(error)}`);
    }

    // Optional transactional confirmation email (0 extra credits, non-fatal).
    let confirmationEmailSent = false;
    if (portal.send_confirmation_email) {
      try {
        const draft = buildConfirmationEmailDraft(
          form.name,
          roleLabel,
          companyName,
          applicationRef,
        );
        const result = await this.sendEmailImpl(
          draft,
          form.email,
          this.config === undefined ? {} : { config: this.config },
        );
        confirmationEmailSent = result.includes('✅');
      } catch (error) {
        logger.warn(`[portal] Confirmation email notice: ${String(error)}`);
      }
    }

    return {
      status: 'received',
      application_ref: applicationRef,
      role: roleLabel,
      company_name: companyName,
      submitted_at: submittedAt,
      confirmation_email_sent: confirmationEmailSent,
    };
  }
}

export function createPortalService(options: PortalServiceOptions = {}): PortalService {
  return new PortalService(options);
}
