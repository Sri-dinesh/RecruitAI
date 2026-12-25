import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import request from 'supertest';

import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import { errorHandler, notFoundHandler } from '../src/middleware/error-handler.js';
import { jsonBodyParser } from '../src/middleware/json-body.js';
import { createApiRouter } from '../src/routes/index.js';
import { isSafeHttpUrl } from '../src/schemas/common.js';
import { createIngestionService } from '../src/services/ingestion-service.js';
import { createPortalService } from '../src/services/portal-service.js';
import {
  CANDIDATE_ONE,
  devConfig,
  JOB_ONE,
  SESSION_ONE,
  USER_ID,
  seedCandidate,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

describe('security hardening regression suite', () => {
  it('blocks non-http(s) URL schemes in isSafeHttpUrl', () => {
    assert.equal(isSafeHttpUrl('https://linkedin.com/in/ada'), true);
    assert.equal(isSafeHttpUrl('http://meet.example.com/room'), true);
    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('vbscript:msgbox(1)'), false);
    assert.equal(isSafeHttpUrl('not-a-url'), false);
  });

  it('rejects javascript: URLs on interview meeting_link and neutralizes CSV formula injection', async () => {
    await withPhase15(async ({ app, db }) => {
      seedJob(db, { id: JOB_ONE, jd: { role: 'Engineer' } });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      seedCandidate(db, {
        id: CANDIDATE_ONE,
        name: '=HYPERLINK("http://evil.example","Click")',
        metadata: { session_id: SESSION_ONE },
      });

      await request(app)
        .post('/api/interviews')
        .send({
          candidate_id: CANDIDATE_ONE,
          session_id: SESSION_ONE,
          scheduled_at: '2026-12-25T10:00:00.000Z',
          meeting_link: 'javascript:alert(document.cookie)',
        })
        .expect(422);

      const csvRes = await request(app)
        .post('/api/export/ats')
        .send({ format: 'csv', session_id: SESSION_ONE })
        .expect(200);
      assert.ok(
        csvRes.text.includes(`"'=HYPERLINK(`),
        `expected formula neutralized, got: ${csvRes.text}`,
      );
    });
  });

  it('rejects javascript: linkedin_url and prevents double-billing credits on duplicate portal submissions', async () => {
    let emailsSent = 0;
    await withPhase15(
      async ({ db, store, paymentService }) => {
        seedJob(db, {
          id: JOB_ONE,
          status: 'active',
          jd: { role: 'Backend Dev', required_skills: ['TypeScript'] },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });

        const ingestionService = createIngestionService({
          config: devConfig(),
          store: createSqliteWorkspaceStore(db),
          embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
        });
        const portalService = createPortalService({
          config: devConfig(),
          queryStore: store,
          ingestionService,
          paymentService,
          parseDocumentImpl: async (buf) => buf.toString('utf8'),
          parseResumeImpl: async (rawText) => ({
            candidate_id: '',
            name: 'Ada',
            raw_text: rawText,
            match_score: null,
            matched_skills: null,
            gaps: null,
            experience_years: 4,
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
          sendEmailImpl: async () => {
            emailsSent += 1;
            return '✅ **Email sent successfully via SMTP!**';
          },
        });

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
          .send({ enabled: true, send_confirmation_email: true, custom_questions: [] })
          .expect(200);
        const token = String(cfg.body.token);

        // XSS URL blocked at schema boundary
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Attacker')
          .field('email', 'evil@example.com')
          .field('linkedin_url', 'javascript:alert(1)')
          .field('consent', 'true')
          .attach('resume', Buffer.from('Some resume text content that is long enough'), 'r.txt')
          .expect(422);

        const resumeBuf = Buffer.from('Built production TypeScript services for four years.');

        // First submission bills 1 credit & sends 1 email
        const first = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Ada Lovelace')
          .field('email', 'ada@example.com')
          .field('consent', 'true')
          .attach('resume', resumeBuf, 'ada.txt')
          .expect(201);
        assert.equal(await paymentService.getUserCredits(USER_ID), 4);
        assert.equal(emailsSent, 1);

        // Duplicate re-submission returns same reference WITHOUT double-billing or duplicate email
        const second = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${token}`)
          .field('token', token)
          .field('name', 'Ada Lovelace')
          .field('email', 'ada@example.com')
          .field('consent', 'true')
          .attach('resume', resumeBuf, 'ada.txt')
          .expect(201);
        assert.equal(second.body.application_ref, first.body.application_ref);
        assert.equal(await paymentService.getUserCredits(USER_ID), 4);
        assert.equal(emailsSent, 1);
      },
      { credits: 5 },
    );
  });
});
