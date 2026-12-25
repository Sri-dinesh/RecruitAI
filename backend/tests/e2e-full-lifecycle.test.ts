import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import request from 'supertest';

import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import { errorHandler, notFoundHandler } from '../src/middleware/error-handler.js';
import { jsonBodyParser } from '../src/middleware/json-body.js';
import { createApiRouter } from '../src/routes/index.js';
import { createInterviewService } from '../src/services/interview-service.js';
import { createIngestionService } from '../src/services/ingestion-service.js';
import { createPortalService } from '../src/services/portal-service.js';
import { createReviewService } from '../src/services/review-service.js';
import {
  devConfig,
  JOB_ONE,
  JOB_TWO,
  OTHER_USER_ID,
  SESSION_ONE,
  SESSION_TWO,
  USER_ID,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

function unfoldIcs(ics: string): string {
  return ics.replace(/\r\n[ \t]/g, '');
}

describe('full end-to-end recruiting lifecycle & adversarial edge cases', () => {
  it('runs the entire JD -> Portal -> RealityCheck -> Rubric -> Pipeline -> Review -> Interviews/Scorecards -> Export -> Zero-Credit -> Isolation lifecycle', async () => {
    let clockMs = Date.parse('2026-12-21T12:00:00.000Z');
    const sentEmails: Array<{ to: string; draft: string }> = [];

    await withPhase15(
      async ({ db, store, paymentService }) => {
        const config = devConfig();
        const ingestionService = createIngestionService({
          config,
          store: createSqliteWorkspaceStore(db),
          embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
        });

        const portalService = createPortalService({
          config,
          queryStore: store,
          ingestionService,
          paymentService,
          now: () => new Date(clockMs),
          parseDocumentImpl: async (buf) => buf.toString('utf8'),
          parseResumeImpl: async (rawText) => {
            const lower = rawText.toLowerCase();
            const skills: string[] = [];
            if (lower.includes('typescript') || /\bts\b/.test(lower)) skills.push('ts');
            if (lower.includes('postgresql') || lower.includes('postgres')) skills.push('postgres');
            if (lower.includes('kubernetes') || /\bk8s\b/.test(lower)) skills.push('k8s');
            if (lower.includes('golang') || /\bgo\b/.test(lower)) skills.push('go');
            const yearsMatch = /(\d+)\s+years?/i.exec(rawText);
            return {
              candidate_id: '',
              name: 'Parsed Candidate',
              raw_text: rawText,
              match_score: null,
              matched_skills: null,
              gaps: null,
              experience_years: yearsMatch ? Number(yearsMatch[1]) : 1,
              red_flags: null,
              email: null,
              phone: null,
              location: null,
              headline: null,
              summary: null,
              skills,
              work_experience: [],
              education: lower.includes('b.tech') || lower.includes('ms cs') ? ['BS CS'] : [],
              certifications: lower.includes('cka') ? ['CKA'] : [],
              links: [],
              languages: [],
              consent_at: null,
              consent_version: '1.0',
              source: 'public_portal',
            };
          },
          sendEmailImpl: async (draft, to) => {
            sentEmails.push({ to, draft });
            return '✅ **Email sent successfully via SMTP!**';
          },
        });

        const reviewService = createReviewService({
          config,
          queryStore: store,
          now: () => new Date(clockMs),
        });

        const interviewService = createInterviewService({
          config,
          queryStore: store,
          paymentService,
          now: () => new Date(clockMs),
        });

        const app = express();
        app.use(jsonBodyParser);
        const { createPublicPortalRouter } = await import('../src/routes/portal.js');
        // High cap here so all valid + invalid edge cases execute on one loopback IP;
        // burst 429 protection is explicitly asserted in public-portal.test.ts.
        app.use(
          '/api/public',
          createPublicPortalRouter({ config, portalService, publicApplyMaxPerWindow: 30 }),
        );
        app.use(
          '/api',
          createApiRouter({
            config,
            workspaceQueryStore: store,
            paymentService,
            ingestionService,
            portalService,
            reviewService,
          }),
        );
        // Mount interviewService directly to exercise deterministic clock
        const { createInterviewsRouter } = await import('../src/routes/interviews.js');
        const { requireAuth } = await import('../src/middleware/auth.js');
        app.use(
          '/api/interviews-custom',
          createInterviewsRouter({ config, auth: requireAuth({ config }), interviewService }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        // Seed 2 jobs in the same tenant
        seedJob(db, {
          id: JOB_ONE,
          status: 'active',
          jd: {
            role: 'Senior Backend Engineer',
            company_name: 'Acme Systems',
            required_skills: ['TypeScript', 'PostgreSQL', 'Kubernetes'],
            preferred_skills: ['Go'],
            experience_years: 6,
          },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE, title: 'Backend Hire' });

        seedJob(db, {
          id: JOB_TWO,
          status: 'active',
          jd: {
            role: 'Frontend Engineer',
            company_name: 'Acme Systems',
            required_skills: ['TypeScript'],
            experience_years: 2,
          },
        });
        seedSession(db, { id: SESSION_TWO, jobId: JOB_TWO, title: 'Frontend Hire' });

        // ── 1. Enable public portals on both jobs ─────────────────────────────
        const p1 = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({
            enabled: true,
            headline: 'Staff Backend Engineer',
            send_confirmation_email: true,
            custom_questions: [
              { id: 'q_auth', prompt: 'Valid work auth?', type: 'yes_no', required: true },
              { id: 'q_yrs', prompt: 'Production API years?', type: 'number', required: false },
            ],
          })
          .expect(200);
        const tok1 = String(p1.body.token);

        const p2 = await request(app)
          .put(`/api/sessions/${SESSION_TWO}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);
        const tok2 = String(p2.body.token);

        // ── 2. Portal adversarial edge cases ─────────────────────────────────
        // Bad screening answer types
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Bad Answer')
          .field('email', 'bad@example.com')
          .field('consent', 'true')
          .field('answers_json', '{not-json')
          .attach('resume', Buffer.from('TypeScript developer with 5 years experience'), 'a.txt')
          .expect(400);

        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Maybe Answer')
          .field('email', 'maybe@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Maybe' }))
          .attach('resume', Buffer.from('TypeScript developer with 5 years experience'), 'a.txt')
          .expect(400);

        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Nan Answer')
          .field('email', 'nan@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes', q_yrs: 'abc' }))
          .attach('resume', Buffer.from('TypeScript developer with 5 years experience'), 'a.txt')
          .expect(400);

        // Unsupported file extension
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Exe Upload')
          .field('email', 'exe@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes' }))
          .attach('resume', Buffer.from('MZ binary fake executable content'), 'malware.exe')
          .expect(400);

        // Tiny unreadable resume (<10 chars)
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Tiny')
          .field('email', 'tiny@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes' }))
          .attach('resume', Buffer.from('hi'), 'tiny.txt')
          .expect(400);

        // Real Applicant #1 (strong match, k8s/ts/postgres synonyms, 7 yrs, Remote, CKA)
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Sébastien "Lead", Jr.')
          .field('email', 'seb@example.com')
          .field('location', 'Remote - India')
          .field('linkedin_url', 'https://linkedin.com/in/sebastien')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes', q_yrs: '7' }))
          .attach(
            'resume',
            Buffer.from(
              '7 years building distributed microservices with ts, postgres, k8s, and golang. MS CS, CKA certified. Led cross-functional agile teams.',
            ),
            'seb.txt',
          )
          .expect(201);

        // Real Applicant #2 (formula injection name, 3 yrs, Austin, lacks k8s)
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', '=SUM(1,2)')
          .field('email', 'grace@example.com')
          .field('location', 'Austin, TX')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes', q_yrs: '3' }))
          .attach(
            'resume',
            Buffer.from('3 years writing TypeScript and PostgreSQL backend APIs. B.Tech.'),
            'grace.txt',
          )
          .expect(201);

        // Real Applicant #3 (2 yrs, Remote, lacks k8s & postgres)
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Liam Chen')
          .field('email', 'liam@example.com')
          .field('location', 'Remote - Global')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'No' }))
          .attach(
            'resume',
            Buffer.from('2 years building TypeScript web apps and REST APIs.'),
            'liam.txt',
          )
          .expect(201);

        // Credits: started with 4 -> 3 unique applicants -> 1 credit left!
        assert.equal(await paymentService.getUserCredits(USER_ID), 1);
        assert.equal(sentEmails.length, 3);

        // Duplicate re-submission on Job 1 -> STILL 1 credit left, NO 4th email
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Sébastien Dup')
          .field('email', 'seb@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes' }))
          .attach(
            'resume',
            Buffer.from(
              '7 years building distributed microservices with ts, postgres, k8s, and golang.',
            ),
            'seb2.txt',
          )
          .expect(201);
        assert.equal(await paymentService.getUserCredits(USER_ID), 1);
        assert.equal(sentEmails.length, 3);

        // Cross-job application: SAME candidate applies to JOB_TWO -> ALLOWED! Bills final 1 credit -> 0 left!
        await request(app)
          .post(`/api/public/jobs/${JOB_TWO}/apply?k=${tok2}`)
          .field('token', tok2)
          .field('name', 'Liam Chen')
          .field('email', 'liam@example.com')
          .field('consent', 'true')
          .attach(
            'resume',
            Buffer.from('2 years building TypeScript web apps and REST APIs.'),
            'liam.txt',
          )
          .expect(201);
        assert.equal(await paymentService.getUserCredits(USER_ID), 0);

        // Owner now at 0 credits -> NEW applicant gets generic 503 (never leaks billing/credit keywords!)
        const paused = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Blocked Newcomer')
          .field('email', 'blocked@example.com')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_auth: 'Yes' }))
          .attach(
            'resume',
            Buffer.from('5 years building TypeScript and PostgreSQL systems.'),
            'b.txt',
          )
          .expect(503);
        assert.ok(!String(paused.body.detail).toLowerCase().includes('credit'));
        assert.ok(!String(paused.body.detail).toLowerCase().includes('billing'));

        // Verify ALL 3 applicants landed in SESSION_ONE
        const sess1 = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const resumes = sess1.body.resumes as Array<Record<string, unknown>>;
        assert.equal(resumes.length, 3);
        const seb = resumes.find((r) => r['email'] === 'seb@example.com')!;
        const grace = resumes.find((r) => r['email'] === 'grace@example.com')!;
        const liam = resumes.find((r) => r['email'] === 'liam@example.com')!;
        const sebId = String(seb['candidate_id']);
        const graceId = String(grace['candidate_id']);
        const liamId = String(liam['candidate_id']);

        // ── 3. Zero-credit deterministic JD Reality Check + Adjustments ──────
        const rc = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/jd/reality-check`)
          .expect(200);
        assert.equal(rc.body.total_candidates, 3);
        const k8sMetric = (
          rc.body.required_skills as Array<{
            skill: string;
            matched_count: number;
            exclusive_drop_count: number;
          }>
        ).find((m) => m.skill === 'Kubernetes')!;
        assert.equal(k8sMetric.matched_count, 1);
        assert.equal(k8sMetric.exclusive_drop_count, 1); // Grace matched TS + PG, missed only K8s!

        // Move K8s -> preferred, lower exp to 3 yrs (still 0 credits!)
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'move_skill_to_preferred', skill: 'Kubernetes' })
          .expect(200);
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'set_experience_years', experience_years: 3 })
          .expect(200);

        // Ensure public_portal wasn't wiped by JD adjustments
        const portalStillLive = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/portal`)
          .expect(200);
        assert.equal(portalStillLive.body.enabled, true);
        assert.equal(portalStillLive.body.token, tok1);

        // ── 4. Rubric extreme weight & history cap edge cases (0 credits) ────
        await request(app)
          .put(`/api/sessions/${SESSION_ONE}/rubric`)
          .send({
            weights: {
              technical: 100,
              experience: 0,
              architecture: 0,
              leadership: 0,
              education: 0,
            },
          })
          .expect(200);

        // Invalid weights rejected (sum 99, sum 101, negative, fractional)
        for (const badWeights of [
          { technical: 99, experience: 0, architecture: 0, leadership: 0, education: 0 },
          { technical: 101, experience: 0, architecture: 0, leadership: 0, education: 0 },
          { technical: 110, experience: -10, architecture: 0, leadership: 0, education: 0 },
          { technical: 33.5, experience: 26.5, architecture: 15, leadership: 15, education: 10 },
        ]) {
          await request(app)
            .put(`/api/sessions/${SESSION_ONE}/rubric`)
            .send({ weights: badWeights })
            .expect(422);
        }

        // Apply 21 more calibrations -> history strictly capped at 20
        let lastApplied;
        for (let i = 0; i < 21; i += 1) {
          lastApplied = await request(app)
            .put(`/api/sessions/${SESSION_ONE}/rubric`)
            .send({
              weights: {
                technical: 50,
                experience: 20,
                architecture: 15,
                leadership: 10,
                education: 5,
              },
              knockout_rules: {
                min_experience_years: 3,
                must_have_skills: ['TypeScript'],
                location_keywords: ['Remote'],
                min_match_score: 40,
              },
              note: `Rev ${i + 1}`,
            })
            .expect(200);
        }
        assert.equal(lastApplied!.body.history.length, 20);
        assert.equal(lastApplied!.body.history[0].note, 'Rev 21');

        // ── 5. Pipeline bulk transitions + GDPR guard + notes ────────────────
        await request(app)
          .post('/api/candidates/status/bulk')
          .send({ candidate_ids: [liamId], status: 'rejected', actor: 'automated_agent' })
          .expect(403);

        await request(app)
          .post('/api/candidates/status/bulk')
          .send({ candidate_ids: [sebId, graceId], status: 'shortlisted' })
          .expect(200);

        await request(app)
          .post(`/api/candidates/${sebId}/notes`)
          .send({ content: 'Strong CKA & distributed background; fast-track!' })
          .expect(200);
        await request(app)
          .post(`/api/candidates/${sebId}/notes`)
          .send({ content: '   ' })
          .expect(422);

        // ── 6. Review links: Blind Mode + 20-link cap + revoke + expiry ──────
        const reviewCreated = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({
            label: 'Blind Committee',
            candidate_ids: [sebId, graceId],
            expires_in_hours: 48,
            blind_mode: true,
            show_scores: false,
          })
          .expect(201);
        const revTok = String(reviewCreated.body.token);
        const revId = String(reviewCreated.body.id);

        const pubReview = await request(app)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(revTok)}`)
          .expect(200);
        assert.equal(pubReview.body.candidates.length, 2);
        const revJson = JSON.stringify(pubReview.body);
        assert.ok(!revJson.includes('seb@example.com'));
        assert.ok(!revJson.includes('grace@example.com'));
        assert.ok(!revJson.includes('Liam Chen'));
        assert.ok(!revJson.includes('Strong CKA')); // internal recruiter note hidden!
        assert.ok(!revJson.includes('linkedin.com/in/sebastien'));

        // Panelist feedback upsert (never mutates pipeline status!)
        await request(app)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token: revTok,
            candidate_id: graceId,
            reviewer_name: 'HM Alice',
            reviewer_email: 'hm@acme.com',
            decision: 'reject',
            comment: 'Location mismatch',
          })
          .expect(200);

        // 19 more active links -> 20 total allowed; 21st rejected with 400!
        for (let i = 0; i < 19; i += 1) {
          await request(app)
            .post(`/api/sessions/${SESSION_ONE}/review-links`)
            .send({ label: `Panel ${i}`, candidate_ids: [sebId], expires_in_hours: 24 })
            .expect(201);
        }
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({ label: 'Overflow Link', candidate_ids: [sebId], expires_in_hours: 24 })
          .expect(400);

        // Revoke -> 410 Gone
        await request(app).delete(`/api/sessions/${SESSION_ONE}/review-links/${revId}`).expect(200);
        await request(app)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(revTok)}`)
          .expect(410);

        // Advance clock past 24h TTL -> an unrevoked 24h panel link returns 410 Gone (expired)
        const expLinkRes = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/review-links`)
          .expect(200);
        const panelCount = (expLinkRes.body.links as Array<{ status: string }>).filter(
          (l) => l.status === 'active',
        ).length;
        assert.equal(panelCount, 19);
        clockMs += 25 * 3600 * 1000;
        const afterExpiry = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/review-links`)
          .expect(200);
        assert.equal(
          (afterExpiry.body.links as Array<{ status: string }>).filter((l) => l.status === 'active')
            .length,
          0,
        );

        // ── 7. Interviews, .ics RFC 5545, multi-round scorecards & cancelled ─
        const iv1 = await request(app)
          .post('/api/interviews-custom')
          .send({
            candidate_id: sebId,
            session_id: SESSION_ONE,
            scheduled_at: '2026-12-23T15:00:00.000Z',
            duration_minutes: 60,
            round_title: 'System Design, Part 1; Core',
            meeting_link: 'https://meet.google.com/abc-defg-hij',
            notes: 'Probe multi-region failover,\nreplication lag; and SLIs.',
          })
          .expect(201);
        const iv1Id = String(iv1.body.id);

        const iv2 = await request(app)
          .post('/api/interviews-custom')
          .send({
            candidate_id: sebId,
            session_id: SESSION_ONE,
            scheduled_at: '2026-12-24T15:00:00.000Z',
            duration_minutes: 45,
            round_title: 'Cancelled Round',
          })
          .expect(201);
        const iv2Id = String(iv2.body.id);

        // Duration bounds validation
        await request(app)
          .post('/api/interviews-custom')
          .send({ candidate_id: sebId, scheduled_at: '2026-12-25T10:00:00Z', duration_minutes: 10 })
          .expect(422);
        await request(app)
          .post('/api/interviews-custom')
          .send({
            candidate_id: sebId,
            scheduled_at: '2026-12-25T10:00:00Z',
            duration_minutes: 300,
          })
          .expect(422);

        // Verify .ics escaping & RFC 5545 structure
        const icsRes = await request(app).get(`/api/interviews-custom/${iv1Id}/ics`).expect(200);
        const unfolded = unfoldIcs(icsRes.text);
        assert.ok(unfolded.includes('BEGIN:VCALENDAR'));
        assert.ok(unfolded.includes('BEGIN:VEVENT'));
        assert.ok(unfolded.includes('END:VCALENDAR'));
        assert.ok(unfolded.includes('\\,') && unfolded.includes('\\;'));

        // Submit Split Panel on Round 1 + bogus scorecard on Round 2 then cancel Round 2
        await request(app)
          .post(`/api/interviews-custom/${iv1Id}/scorecards`)
          .send({
            interviewer_name: 'Alice',
            interviewer_email: 'alice@acme.com',
            decision: 'strong_hire',
            ratings: {
              technical_depth: 5,
              problem_solving: 5,
              architecture: 5,
              communication: 4,
              culture_collaboration: 4,
            },
            summary: 'Top 1% design clarity',
          })
          .expect(200);
        await request(app)
          .post(`/api/interviews-custom/${iv1Id}/scorecards`)
          .send({
            interviewer_name: 'Bob',
            interviewer_email: 'bob@acme.com',
            decision: 'no_hire',
            ratings: {
              technical_depth: 4,
              problem_solving: 4,
              architecture: 2,
              communication: 4,
              culture_collaboration: 4,
            },
            summary: 'Concerned about failover answer',
          })
          .expect(200);

        // Add Strong No Hire to Round 2 then CANCEL Round 2 -> MUST be excluded from rollup!
        await request(app)
          .post(`/api/interviews-custom/${iv2Id}/scorecards`)
          .send({
            interviewer_name: 'Eve',
            interviewer_email: 'eve@acme.com',
            decision: 'strong_no_hire',
            ratings: {
              technical_depth: 1,
              problem_solving: 1,
              architecture: 1,
              communication: 1,
              culture_collaboration: 1,
            },
            summary: 'Cancelled mistakenly scheduled session',
          })
          .expect(200);
        await request(app)
          .patch(`/api/interviews-custom/${iv2Id}`)
          .send({ status: 'cancelled' })
          .expect(200);

        // Nonexistent scorecard delete -> 404
        await request(app)
          .delete(`/api/interviews-custom/${iv1Id}/scorecards/nonexistent-id`)
          .expect(404);

        const finalSess = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const sebFinal = (finalSess.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === sebId,
        )!;
        const cal = sebFinal['scorecard_calibration'] as {
          count: number;
          consensus_label: string;
          disagreement_detected: boolean;
        };
        assert.equal(cal.count, 2, 'cancelled interview scorecard must be excluded');
        assert.equal(cal.consensus_label, 'Split Panel');
        assert.equal(cal.disagreement_detected, true);

        // Grace's status MUST still be 'shortlisted' despite HM reject recommendation!
        const graceFinal = (finalSess.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === graceId,
        )!;
        assert.equal(graceFinal['status'], 'shortlisted');

        // ── 8. ATS CSV Export RFC 4180 & formula neutralization ──────────────
        const csvRes = await request(app)
          .post('/api/export/ats')
          .send({ format: 'csv', session_id: SESSION_ONE })
          .expect(200);
        assert.ok(csvRes.text.includes(`"'=SUM(1,2)"`), `formula not neutralized: ${csvRes.text}`);
        assert.ok(
          csvRes.text.includes(`"Sébastien ""Lead"", Jr."`),
          `RFC 4180 escaping failed: ${csvRes.text}`,
        );

        // ── 9. Metered AI routes fail with 402 at 0 credits ──────────────────
        await request(app)
          .post('/api/candidates/evaluate')
          .send({
            candidate_id: sebId,
            tech_score: 5,
            comm_score: 5,
            notes: 'x',
            session_id: SESSION_ONE,
          })
          .expect(402);
        await request(app)
          .post('/api/interviews-custom/prep-kit')
          .send({ candidate_id: sebId, session_id: SESSION_ONE })
          .expect(402);
        await request(app)
          .post('/api/email/send')
          .send({ recipient_email: 'seb@example.com', subject: 'Hi', body: 'Hello' })
          .expect(402);

        // ── 10. Malformed IDs never 500 + strict cross-tenant 404 isolation ──
        for (const badId of ['not-a-uuid', '../../etc/passwd']) {
          const r = await request(app).get(`/api/public/jobs/${encodeURIComponent(badId)}?k=abc`);
          assert.ok(r.status === 404 || r.status === 403, `unexpected ${r.status} for ${badId}`);
        }

        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/rubric`).expect(404);
            await request(otherApp)
              .get(`/api/sessions/${SESSION_ONE}/jd/reality-check`)
              .expect(404);
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/portal`).expect(404);
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/review-links`).expect(404);
            await request(otherApp).get(`/api/interviews/${iv1Id}/scorecards`).expect(404);
          },
          {
            config: {
              ...devConfig(),
              auth: { ...devConfig().auth, localDevUserId: OTHER_USER_ID },
            },
          },
        );
      },
      { credits: 4 },
    );
  });

  it('survives cross-job screening answer isolation, zero-skill JDs, scorecard clear-to-pending, and blind/link edge cases', async () => {
    await withPhase15(
      async ({ db, store, paymentService }) => {
        const config = devConfig();
        const ingestionService = createIngestionService({
          config,
          store: createSqliteWorkspaceStore(db),
          embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
        });
        const portalService = createPortalService({
          config,
          queryStore: store,
          ingestionService,
          paymentService,
          parseDocumentImpl: async (buf) => buf.toString('utf8'),
          parseResumeImpl: async (rawText) => ({
            candidate_id: '',
            name: 'Parsed',
            raw_text: rawText,
            match_score: null,
            matched_skills: null,
            gaps: null,
            experience_years: 0,
            red_flags: null,
            email: null,
            phone: null,
            location: null,
            headline: null,
            summary: null,
            skills: [],
            work_experience: [],
            education: [],
            certifications: [],
            links: [],
            languages: [],
            consent_at: null,
            consent_version: '1.0',
            source: 'public_portal',
          }),
          sendEmailImpl: async () => 'ℹ️ **Simulated**',
        });

        const app = express();
        app.use(jsonBodyParser);
        const { createPublicPortalRouter } = await import('../src/routes/portal.js');
        app.use(
          '/api/public',
          createPublicPortalRouter({ config, portalService, publicApplyMaxPerWindow: 20 }),
        );
        app.use(
          '/api',
          createApiRouter({
            config,
            workspaceQueryStore: store,
            paymentService,
            ingestionService,
            portalService,
          }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        // Job 1 has a required screening question; Job 2 has NO skills, 0 yrs, NO questions
        seedJob(db, {
          id: JOB_ONE,
          status: 'active',
          jd: { role: 'Role A', required_skills: ['TypeScript'], experience_years: 0 },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
        seedJob(db, {
          id: JOB_TWO,
          status: 'active',
          jd: { role: 'Open Generalist', required_skills: [], experience_years: 0 },
        });
        seedSession(db, { id: SESSION_TWO, jobId: JOB_TWO });

        const p1 = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({
            enabled: true,
            send_confirmation_email: false,
            custom_questions: [
              { id: 'q_a', prompt: 'Job A Answer?', type: 'text', required: true },
            ],
          })
          .expect(200);
        const p2 = await request(app)
          .put(`/api/sessions/${SESSION_TWO}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);

        const resume = Buffer.from('Same candidate applying to two completely different jobs.');
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${String(p1.body.token)}`)
          .field('token', String(p1.body.token))
          .field('name', 'Alex Multi')
          .field('email', 'alex@multi.dev')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({ q_a: 'Specific to Role A' }))
          .attach('resume', resume, 'alex.txt')
          .expect(201);

        await request(app)
          .post(`/api/public/jobs/${JOB_TWO}/apply?k=${String(p2.body.token)}`)
          .field('token', String(p2.body.token))
          .field('name', 'Alex Multi')
          .field('email', 'alex@multi.dev')
          .field('consent', 'true')
          .field('answers_json', JSON.stringify({}))
          .attach('resume', resume, 'alex.txt')
          .expect(201);

        // Role A MUST preserve its own screening answer even after applying to Role B!
        const sess1 = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const alexInA = (sess1.body.resumes as Array<Record<string, unknown>>)[0]!;
        const answersInA = alexInA['screening_answers'] as Array<{ answer: string }>;
        assert.equal(answersInA.length, 1);
        assert.equal(answersInA[0]!.answer, 'Specific to Role A');
        const alexId = String(alexInA['candidate_id']);

        // Zero-skill, zero-experience JD MUST produce finite numbers (zero NaN/Infinity)
        const rc2 = await request(app)
          .get(`/api/sessions/${SESSION_TWO}/jd/reality-check`)
          .expect(200);
        assert.ok(Number.isFinite(rc2.body.feasibility_score));
        assert.ok(Number.isFinite(rc2.body.experience.pool_avg_years));
        assert.ok(Number.isFinite(rc2.body.experience.pool_median_years));

        const rub2 = await request(app)
          .put(`/api/sessions/${SESSION_TWO}/rubric`)
          .send({
            weights: {
              technical: 20,
              experience: 20,
              architecture: 20,
              leadership: 20,
              education: 20,
            },
          })
          .expect(200);
        assert.ok(Number.isFinite(rub2.body.summary.avg_score));

        // JD adjustment error paths + round-trip move skill
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'move_skill_to_preferred', skill: 'DoesNotExist' })
          .expect(404);
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'move_skill_to_preferred', skill: 'TypeScript' })
          .expect(200);
        const restored = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'move_skill_to_required', skill: 'TypeScript' })
          .expect(200);
        assert.deepEqual(restored.body.jd_structured.required_skills, ['TypeScript']);
        assert.deepEqual(restored.body.jd_structured.preferred_skills, []);

        // Review links: cross-tenant/unknown candidate rejected (400), dup IDs deduped, two links isolate votes, revoke idempotent
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({ label: 'Bad Cand', candidate_ids: ['99999999-9999-4999-8999-999999999999'] })
          .expect(400);

        const l1 = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({ label: 'Link One', candidate_ids: [alexId, alexId], expires_in_hours: 24 })
          .expect(201);
        assert.equal(l1.body.candidate_count, 1);

        const l2 = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({ label: 'Link Two', candidate_ids: [alexId], expires_in_hours: 24 })
          .expect(201);

        await request(app)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token: String(l1.body.token),
            candidate_id: alexId,
            reviewer_name: 'H1',
            reviewer_email: 'h1@co.com',
            decision: 'approve',
          })
          .expect(200);
        await request(app)
          .post(`/api/public/review/${JOB_ONE}/feedback`)
          .send({
            token: String(l2.body.token),
            candidate_id: alexId,
            reviewer_name: 'H2',
            reviewer_email: 'h2@co.com',
            decision: 'reject',
          })
          .expect(200);

        const pub1 = await request(app)
          .get(`/api/public/review/${JOB_ONE}?k=${encodeURIComponent(String(l1.body.token))}`)
          .expect(200);
        assert.equal(pub1.body.candidates[0].consensus.approve, 1);
        assert.equal(pub1.body.candidates[0].consensus.reject, 0);

        const rev1 = await request(app)
          .delete(`/api/sessions/${SESSION_ONE}/review-links/${String(l1.body.id)}`)
          .expect(200);
        const rev2 = await request(app)
          .delete(`/api/sessions/${SESSION_ONE}/review-links/${String(l1.body.id)}`)
          .expect(200);
        assert.equal(rev1.body.revoked_at, rev2.body.revoked_at);
        await request(app)
          .delete(`/api/sessions/${SESSION_ONE}/review-links/nonexistent-link`)
          .expect(404);

        // Scorecard delete all -> reverts cleanly to Pending
        const iv = await request(app)
          .post('/api/interviews')
          .send({
            candidate_id: alexId,
            session_id: SESSION_ONE,
            scheduled_at: '2026-12-26T10:00:00Z',
          })
          .expect(201);
        const sc = await request(app)
          .post(`/api/interviews/${String(iv.body.id)}/scorecards`)
          .send({
            interviewer_name: 'Alice',
            interviewer_email: 'alice@co.com',
            decision: 'strong_hire',
            ratings: {
              technical_depth: 5,
              problem_solving: 5,
              architecture: 5,
              communication: 5,
              culture_collaboration: 5,
            },
            summary: 'Great',
          })
          .expect(200);
        const emptied = await request(app)
          .delete(
            `/api/interviews/${String(iv.body.id)}/scorecards/${String(sc.body.scorecard.id)}`,
          )
          .expect(200);
        assert.equal(emptied.body.calibration.consensus_label, 'Pending');
        assert.equal(emptied.body.calibration.count, 0);
        assert.equal(emptied.body.calibration.disagreement_detected, false);
      },
      { credits: 5 },
    );
  });
});
