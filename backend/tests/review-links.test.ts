import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import request from 'supertest';

import { requireAuth } from '../src/middleware/auth.js';
import { errorHandler, notFoundHandler } from '../src/middleware/error-handler.js';
import { jsonBodyParser } from '../src/middleware/json-body.js';
import { createPublicReviewRouter, createReviewManagementRouter } from '../src/routes/review.js';
import { createReviewService } from '../src/services/review-service.js';
import {
  APPLICATION_ONE,
  CANDIDATE_ONE,
  CANDIDATE_TWO,
  devConfig,
  JOB_ONE,
  OTHER_USER_ID,
  SESSION_ONE,
  USER_ID,
  seedApplication,
  seedCandidate,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

describe('shareable hiring manager review links', () => {
  it('supports hashed one-time tokens, server-side Blind Mode, hidden scores, scoped shortlists, advisory upsert feedback, expiry, and revocation', async () => {
    let clockMs = Date.parse('2026-12-21T12:00:00.000Z');

    await withPhase15(
      async ({ app, db, store, paymentService }) => {
        const reviewService = createReviewService({
          config: devConfig(),
          queryStore: store,
          now: () => new Date(clockMs),
        });

        const testApp = express();
        testApp.use(jsonBodyParser);
        testApp.use(
          '/api/sessions',
          createReviewManagementRouter({
            config: devConfig(),
            auth: requireAuth({ config: devConfig() }),
            reviewService,
          }),
        );
        testApp.use(
          '/api/public',
          createPublicReviewRouter({
            config: devConfig(),
            reviewService,
            feedbackMaxPerWindow: 3,
          }),
        );
        testApp.use(notFoundHandler);
        testApp.use(errorHandler);

        seedJob(db, {
          id: JOB_ONE,
          jd: {
            role: 'Staff Backend Engineer',
            company_name: 'Acme Hiring',
            required_skills: ['TypeScript', 'PostgreSQL'],
            rubric_weights: {
              technical: 40,
              experience: 20,
              architecture: 20,
              leadership: 10,
              education: 10,
            },
          },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });

        seedCandidate(db, {
          id: CANDIDATE_ONE,
          name: 'Ada Lovelace',
          email: 'ada@lovelace.dev',
          rawResumeText: 'Ada Lovelace engineered PostgreSQL clusters.',
          metadata: {
            session_id: SESSION_ONE,
            status: 'shortlisted',
            location: 'London, UK',
            linkedin_url: 'https://linkedin.com/in/adalovelace',
            experience_years: 8,
            skills: ['TypeScript', 'PostgreSQL'],
            summary: 'Contact Ada Lovelace at ada@lovelace.dev or +44 7700 900077.',
            skill_evidence: [
              {
                skill: 'PostgreSQL',
                matched_term: 'PostgreSQL',
                excerpt: 'Ada Lovelace tuned PostgreSQL queries.',
              },
            ],
            recruiter_notes: [
              {
                id: 'n1',
                content: 'SECRET INTERNAL NOTE',
                author: 'recruiter',
                created_at: '2026-12-20T00:00:00Z',
              },
            ],
            screening_answers: [
              { question_id: 'q1', prompt: 'Work auth?', answer: 'Yes, contact ada@lovelace.dev' },
            ],
          },
        });
        seedCandidate(db, {
          id: CANDIDATE_TWO,
          name: 'Unshared Candidate',
          email: 'unshared@example.com',
          metadata: { session_id: SESSION_ONE, status: 'new' },
        });
        seedApplication(db, {
          id: APPLICATION_ONE,
          jobId: JOB_ONE,
          candidateId: CANDIDATE_ONE,
          matchScore: 88,
          reasoning: {
            matched_skills: ['TypeScript', 'PostgreSQL'],
            gaps: ['Kubernetes'],
            score_breakdown: {
              technical_score: 36,
              experience_score: 20,
              architecture_score: 16,
              leadership_score: 8,
              education_score: 8,
              total_score: 88,
            },
          },
          status: 'shortlisted',
        });

        // Create blind + score-hidden link sharing ONLY CANDIDATE_ONE
        const created = await request(testApp)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({
            label: 'VP Eng Blind Review',
            candidate_ids: [CANDIDATE_ONE],
            expires_in_hours: 24,
            blind_mode: true,
            show_scores: false,
          })
          .expect(201);

        const token = String(created.body.token);
        const linkId = String(created.body.id);
        assert.ok(token.length >= 16);
        assert.ok(String(created.body.review_path).includes(`/review/${JOB_ONE}?k=`));

        // List endpoint NEVER exposes token or token_hash
        const listRes = await request(testApp)
          .get(`/api/sessions/${SESSION_ONE}/review-links`)
          .expect(200);
        assert.equal(listRes.body.links.length, 1);
        assert.equal('token' in listRes.body.links[0], false);
        assert.equal('token_hash' in listRes.body.links[0], false);
        assert.equal(listRes.body.links[0].token_hint, token.slice(-4));

        // Invalid token -> 403
        await request(testApp).get(`/api/public/review/${JOB_ONE}?k=wrong`).expect(403);

        // Public GET enforces server-side Blind Mode, hides scores, excludes unshared candidate and recruiter notes
        const pub = await request(testApp)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(token)}`)
          .expect(200);
        assert.equal(pub.body.blind_mode, true);
        assert.equal(pub.body.show_scores, false);
        assert.equal(pub.body.candidates.length, 1);

        const serialized = JSON.stringify(pub.body);
        assert.ok(!serialized.includes('Ada Lovelace'));
        assert.ok(!serialized.includes('ada@lovelace.dev'));
        assert.ok(!serialized.includes('7700 900077'));
        assert.ok(!serialized.includes('linkedin.com/in/adalovelace'));
        assert.ok(!serialized.includes('SECRET INTERNAL NOTE'));
        assert.ok(!serialized.includes('Unshared Candidate'));
        assert.ok(!serialized.includes('rubric_weights'));

        const cand = pub.body.candidates[0] as Record<string, unknown>;
        assert.match(String(cand['name']), /^Candidate #[A-F0-9]{4}$/);
        assert.equal(cand['email'], null);
        assert.equal(cand['location'], null);
        assert.equal(cand['match_score'], null);
        assert.equal(cand['score_breakdown'], null);

        // Feedback targeting unshared candidate -> 403
        await request(testApp)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token,
            candidate_id: CANDIDATE_TWO,
            reviewer_name: 'VP Eng',
            reviewer_email: 'vp@acme.com',
            decision: 'approve',
          })
          .expect(403);

        // Submit reject recommendation -> advisory only (GDPR Art. 22: status stays 'shortlisted'), 0 credits consumed
        const fb1 = await request(testApp)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token,
            candidate_id: CANDIDATE_ONE,
            reviewer_name: 'VP Eng',
            reviewer_email: 'vp@acme.com',
            decision: 'reject',
            comment: 'Needs stronger infra depth',
          })
          .expect(200);
        assert.equal(fb1.body.consensus.reject, 1);

        // Same reviewer updating to 'approve' upserts instead of duplicating
        const fb2 = await request(testApp)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token,
            candidate_id: CANDIDATE_ONE,
            reviewer_name: 'VP Eng',
            reviewer_email: 'VP@ACME.COM',
            decision: 'approve',
            comment: 'Changed mind after reviewing SQL notes',
          })
          .expect(200);
        assert.equal(fb2.body.consensus.total, 1);
        assert.equal(fb2.body.consensus.approve, 1);
        assert.equal(fb2.body.consensus.reject, 0);
        // Reviewer emails aren't exposed publicly to other panelists
        assert.equal('reviewer_email' in fb2.body.feedback, false);

        // Verify pipeline status unchanged & credits untouched
        assert.equal(await paymentService.getUserCredits(USER_ID), 10);
        const sessionDetail = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const adaRow = (sessionDetail.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === CANDIDATE_ONE,
        );
        assert.ok(adaRow);
        assert.equal(adaRow['status'], 'shortlisted');
        assert.equal((adaRow['hm_feedback'] as unknown[]).length, 1);

        // Burst feedback hits rate limiter (429 + Retry-After on 4th call)
        const limited = await request(testApp)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token,
            candidate_id: CANDIDATE_ONE,
            reviewer_name: 'VP Eng',
            reviewer_email: 'vp@acme.com',
            decision: 'hold',
          })
          .expect(429);
        assert.ok(limited.headers['retry-after']);

        // Expiry returns 410 Gone
        clockMs += 25 * 3600 * 1000;
        await request(testApp)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(token)}`)
          .expect(410);

        // Reset clock, revoke link -> 410 Gone
        clockMs -= 25 * 3600 * 1000;
        await request(testApp)
          .delete(`/api/sessions/${SESSION_ONE}/review-links/${linkId}`)
          .expect(200);
        await request(testApp)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(token)}`)
          .expect(410);

        // Cross-tenant isolation: another user cannot list/revoke links
        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/review-links`).expect(404);
          },
          {
            config: {
              ...devConfig(),
              auth: { ...devConfig().auth, localDevUserId: OTHER_USER_ID },
            },
          },
        );
      },
      { credits: 10 },
    );
  });
});
