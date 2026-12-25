import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import request from 'supertest';

import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import { createIngestionService } from '../src/services/ingestion-service.js';
import { createPortalService } from '../src/services/portal-service.js';
import {
  devConfig,
  JOB_ONE,
  OTHER_USER_ID,
  SESSION_ONE,
  USER_ID,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

function buildPortalHarness(
  options: {
    credits?: number;
    jobStatus?: string;
    sentEmails?: Array<{ to: string; draft: string }>;
  } = {},
) {
  const sentEmails = options.sentEmails ?? [];
  return {
    sentEmails,
    options: { credits: options.credits ?? 5 },
    setup(
      db: Parameters<typeof createSqliteWorkspaceStore>[0],
      store: NonNullable<Parameters<typeof createPortalService>[0]>['queryStore'],
      paymentService: NonNullable<Parameters<typeof createPortalService>[0]>['paymentService'],
    ) {
      seedJob(db, {
        id: JOB_ONE,
        status: options.jobStatus ?? 'active',
        jd: {
          role: 'Senior Backend Engineer',
          company_name: 'Acme Hiring',
          required_skills: ['TypeScript', 'Kubernetes'],
          experience_years: 4,
          rubric_weights: {
            technical: 50,
            experience: 20,
            architecture: 15,
            leadership: 10,
            education: 5,
          },
          knockout_rules: {
            min_experience_years: 5,
            must_have_skills: ['Kubernetes'],
            location_keywords: [],
            min_match_score: null,
          },
          rubric_version: 2,
        },
      });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });

      const ingestionService = createIngestionService({
        config: devConfig(),
        store: createSqliteWorkspaceStore(db),
        embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
      });

      const portalService = createPortalService({
        config: devConfig(),
        ...(store === undefined ? {} : { queryStore: store }),
        ingestionService,
        ...(paymentService === undefined ? {} : { paymentService }),
        parseDocumentImpl: async (buf) => buf.toString('utf8'),
        parseResumeImpl: async (rawText) => ({
          candidate_id: '',
          name: 'Parsed Name',
          raw_text: rawText,
          match_score: null,
          matched_skills: null,
          gaps: null,
          experience_years: 3,
          red_flags: null,
          email: null,
          phone: null,
          location: null,
          headline: null,
          summary: null,
          skills: ['TypeScript'],
          work_experience: [],
          education: [],
          certifications: [],
          links: [],
          languages: [],
          consent_at: null,
          consent_version: '1.0',
          source: 'public_portal',
        }),
        sendEmailImpl: async (draft, to) => {
          sentEmails.push({ to, draft });
          return '✅ **Email sent successfully via SMTP!**';
        },
      });

      return { portalService, ingestionService };
    },
  };
}

describe('public job application portal', () => {
  it('enforces token security, sanitizes public responses, validates consent/questions, bills 1 credit, and scores via Milestone 3 rubric', async () => {
    const sentEmails: Array<{ to: string; draft: string }> = [];
    const holder = buildPortalHarness({ credits: 3, sentEmails });

    // Build via direct withPhase15 so portalService is wired into createApiRouter
    await withPhase15(
      async ({ app: baseApp, db, store, paymentService }) => {
        const { portalService } = holder.setup(db, store, paymentService);
        void baseApp;

        const express = (await import('express')).default;
        const { createApiRouter } = await import('../src/routes/index.js');
        const { jsonBodyParser } = await import('../src/middleware/json-body.js');
        const { errorHandler, notFoundHandler } =
          await import('../src/middleware/error-handler.js');

        const app = express();
        app.use(jsonBodyParser);
        app.use(
          '/api',
          createApiRouter({
            config: devConfig(),
            workspaceQueryStore: store,
            paymentService,
            portalService,
          }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        // Disabled by default -> public GET 404
        const initialCfg = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/portal`)
          .expect(200);
        assert.equal(initialCfg.body.enabled, false);
        await request(app).get(`/api/public/jobs/${JOB_ONE}`).expect(404);

        // Enable portal with custom screening question
        const enabledCfg = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({
            enabled: true,
            headline: 'Senior Platform Engineer',
            send_confirmation_email: true,
            custom_questions: [
              {
                id: 'q_auth',
                prompt: 'Authorized to work in India?',
                type: 'yes_no',
                required: true,
              },
              { id: 'q_note', prompt: 'Anything else to share?', type: 'text', required: false },
            ],
          })
          .expect(200);
        const token = String(enabledCfg.body.token);
        assert.ok(token.length >= 16);
        assert.ok(String(enabledCfg.body.apply_path).includes(`/apply/${JOB_ONE}?k=`));

        // Bad / missing token -> 403
        await request(app).get(`/api/public/jobs/${JOB_ONE}`).expect(403);
        await request(app).get(`/api/public/jobs/${JOB_ONE}?k=wrong-token`).expect(403);

        // Valid token returns strictly sanitized job payload
        const publicJob = await request(app)
          .get(`/api/public/jobs/${JOB_ONE}?k=${token}`)
          .expect(200);
        assert.equal(publicJob.body.role, 'Senior Platform Engineer');
        assert.equal(publicJob.body.company_name, 'Acme Hiring');
        assert.equal('user_id' in publicJob.body, false);
        assert.equal('rubric_weights' in publicJob.body, false);
        assert.equal('knockout_rules' in publicJob.body, false);
        assert.equal('rubric_history' in publicJob.body, false);

        // Missing consent -> 422
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Ada Lovelace')
          .field('email', 'ada@example.com')
          .field('consent', 'false')
          .attach(
            'resume',
            Buffer.from('Senior TypeScript engineer resume text with details'),
            'ada.txt',
          )
          .expect(422);

        // Missing required screening question -> 400
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Ada Lovelace')
          .field('email', 'ada@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({}))
          .attach(
            'resume',
            Buffer.from('Senior TypeScript engineer resume text with details'),
            'ada.txt',
          )
          .expect(400);

        // Honeypot filled -> silent 201, zero DB writes, zero emails, zero credit burn
        const botRes = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Spam Bot')
          .field('email', 'bot@example.com')
          .field('consent', 'true')
          .field('website', 'http://spam.example')
          .attach('resume', Buffer.from('Spam content here'), 'bot.txt')
          .expect(201);
        assert.equal(botRes.body.status, 'received');
        assert.equal(await paymentService.getUserCredits(USER_ID), 3);
        assert.equal(sentEmails.length, 0);

        // Valid application -> stored, auto-scored with M3 rubric v2, linked to session, 1 credit burned, confirmation email sent
        const applyRes = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Ada Lovelace')
          .field('email', 'ada@example.com')
          .field('location', 'Bengaluru')
          .field('linkedin_url', 'https://linkedin.com/in/ada')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes', q_note: 'Available immediately' }))
          .attach(
            'resume',
            Buffer.from('Built production TypeScript APIs for three years in Bengaluru.'),
            'ada.txt',
          )
          .expect(201);
        assert.equal(applyRes.body.status, 'received');
        assert.equal(applyRes.body.confirmation_email_sent, true);
        assert.match(String(applyRes.body.application_ref), /^APP-[A-F0-9]{8}$/);
        assert.equal('match_score' in applyRes.body, false);
        assert.equal('knockout_evaluation' in applyRes.body, false);

        assert.equal(await paymentService.getUserCredits(USER_ID), 2);
        assert.equal(sentEmails.length, 1);
        assert.equal(sentEmails[0]!.to, 'ada@example.com');

        // Verify candidate appears immediately in campaign session with screening answers + M3 breakdown + knockout flag
        const detail = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const resumes = detail.body.resumes as Array<Record<string, unknown>>;
        assert.equal(resumes.length, 1);
        const ada = resumes[0]!;
        assert.equal(ada['name'], 'Ada Lovelace');
        assert.equal(ada['source'], 'public_portal');
        assert.equal(ada['rubric_version'], 2);
        assert.equal((ada['knockout_evaluation'] as { status: string }).status, 'flagged');
        assert.equal((ada['screening_answers'] as unknown[]).length, 2);
        assert.equal(ada['linkedin_url'], 'https://linkedin.com/in/ada');

        // Rotate token -> old link immediately returns 403
        const rotated = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/portal/rotate-token`)
          .expect(200);
        assert.notEqual(rotated.body.token, token);
        assert.equal(rotated.body.portal_applicant_count, 1);
        await request(app).get(`/api/public/jobs/${JOB_ONE}?k=${token}`).expect(403);
        await request(app)
          .get(`/api/public/jobs/${JOB_ONE}?k=${String(rotated.body.token)}`)
          .expect(200);

        // Cross-tenant isolation: another recruiter cannot read this portal config
        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/portal`).expect(404);
          },
          {
            config: {
              ...devConfig(),
              auth: { ...devConfig().auth, localDevUserId: OTHER_USER_ID },
            },
          },
        );
      },
      { credits: 3 },
    );
  });

  it('pauses public submissions with generic 503 when owner credits reach 0', async () => {
    const holder = buildPortalHarness({ credits: 0 });
    await withPhase15(
      async ({ db, store, paymentService }) => {
        const { portalService } = holder.setup(db, store, paymentService);
        const express = (await import('express')).default;
        const { createApiRouter } = await import('../src/routes/index.js');
        const { jsonBodyParser } = await import('../src/middleware/json-body.js');
        const { errorHandler, notFoundHandler } =
          await import('../src/middleware/error-handler.js');

        const app = express();
        app.use(jsonBodyParser);
        app.use(
          '/api',
          createApiRouter({
            config: devConfig(),
            workspaceQueryStore: store,
            paymentService,
            portalService,
          }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        const cfg = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);
        const token = String(cfg.body.token);

        const res = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Zero Credit Test')
          .field('email', 'zero@example.com')
          .field('consent', 'true')
          .attach('resume', Buffer.from('TypeScript developer resume text content'), 'zero.txt')
          .expect(503);
        assert.ok(!String(res.body.detail).toLowerCase().includes('credit'));
        assert.ok(!String(res.body.detail).toLowerCase().includes('billing'));
      },
      { credits: 0 },
    );
  });

  it('rate-limits burst public application attempts with 429 and Retry-After', async () => {
    const holder = buildPortalHarness({ credits: 10 });
    await withPhase15(
      async ({ db, store, paymentService }) => {
        const { portalService } = holder.setup(db, store, paymentService);
        const express = (await import('express')).default;
        const { createPublicPortalRouter, createPortalManagementRouter } =
          await import('../src/routes/portal.js');
        const { jsonBodyParser } = await import('../src/middleware/json-body.js');
        const { errorHandler, notFoundHandler } =
          await import('../src/middleware/error-handler.js');
        const { requireAuth } = await import('../src/middleware/auth.js');

        const app = express();
        app.use(jsonBodyParser);
        app.use(
          '/api/sessions',
          createPortalManagementRouter({
            config: devConfig(),
            auth: requireAuth({ config: devConfig() }),
            portalService,
          }),
        );
        app.use(
          '/api/public',
          createPublicPortalRouter({
            config: devConfig(),
            portalService,
            publicApplyMaxPerWindow: 2,
          }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        const cfg = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);
        const token = String(cfg.body.token);

        // 1st and 2nd hit allowed (even with invalid form -> 400/422)
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .send({})
          .expect(422);
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .send({})
          .expect(422);
        // 3rd burst attempt rejected by limiter
        const limited = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .send({})
          .expect(429);
        assert.ok(limited.headers['retry-after']);
      },
      { credits: 10 },
    );
  });
});
