import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import request from 'supertest';

import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import { errorHandler, notFoundHandler } from '../src/middleware/error-handler.js';
import { jsonBodyParser } from '../src/middleware/json-body.js';
import { createApiRouter } from '../src/routes/index.js';
import { createPublicPortalRouter } from '../src/routes/portal.js';
import { createIngestionService } from '../src/services/ingestion-service.js';
import { jobDescriptionSchema } from '../src/schemas/jd.js';
import { createInterviewService } from '../src/services/interview-service.js';
import {
  evaluateCandidateDetailed,
  extractSkillEvidence,
  matchSkillsAgainstText,
} from '../src/services/matching.js';
import { createPortalService } from '../src/services/portal-service.js';
import { createPrivacyService } from '../src/services/privacy-service.js';
import { redactPiiForEmbedding } from '../src/services/redaction.js';
import { createReviewService } from '../src/services/review-service.js';
import {
  devConfig,
  JOB_ONE,
  JOB_TWO,
  SESSION_ONE,
  SESSION_TWO,
  USER_ID,
  seedCandidate,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

function makeCandidate(overrides: Record<string, unknown> = {}) {
  return {
    candidate_id: 'cand-1',
    name: 'Test Candidate',
    raw_text: '',
    match_score: null,
    matched_skills: null,
    gaps: null,
    experience_years: 5,
    red_flags: null,
    email: null,
    phone: null,
    location: null,
    headline: null,
    summary: null,
    skills: [] as string[],
    work_experience: [] as string[],
    education: [] as string[],
    certifications: [] as string[],
    links: [] as string[],
    languages: [] as string[],
    consent_at: null,
    consent_version: '1.0',
    source: 'direct_upload',
    ...overrides,
  };
}

describe('adversarial edge cases & regression suite', () => {
  it('redacts Unicode names, punctuated names, and international 5-5 phone numbers without touching years', () => {
    const sample =
      'Sébastien "Lead", Jr. (José) worked from 2019 to 2024. Call +91 98765 43210, 9876543210, or 555-123-4567. Mail: seb@acme.io.';
    const redacted = redactPiiForEmbedding(sample, 'Sébastien "Lead", Jr. José');

    assert.ok(!redacted.includes('Sébastien'), `leaked accented first name: ${redacted}`);
    assert.ok(!redacted.includes('José'), `leaked trailing accented name: ${redacted}`);
    assert.ok(!redacted.includes('Lead'), `leaked quoted middle name: ${redacted}`);
    assert.ok(!redacted.includes('98765'), `leaked Indian phone prefix: ${redacted}`);
    assert.ok(!redacted.includes('43210'), `leaked Indian phone suffix: ${redacted}`);
    assert.ok(!redacted.includes('9876543210'), `leaked 10-digit phone: ${redacted}`);
    assert.ok(!redacted.includes('555-123-4567'), `leaked US phone: ${redacted}`);
    assert.ok(!redacted.includes('seb@acme.io'), `leaked email: ${redacted}`);
    assert.ok(
      redacted.includes('2019') && redacted.includes('2024'),
      `years wrongly redacted: ${redacted}`,
    );
  });

  it('matches C++, C#, .NET, and Node.js accurately without false positives and clamps negative experience', () => {
    const rawText =
      '5 years building C++, C#, .NET, and Node.js services using JavaScript, Django, and neural net models.';
    const { matched, gaps } = matchSkillsAgainstText(
      ['C++', 'C#', '.NET', 'Node.js', 'Java', 'Go'],
      [],
      rawText,
    );

    assert.deepEqual(matched, ['C++', 'C#', '.Net', 'Node.Js']);
    assert.deepEqual(gaps, ['Java', 'Go']);

    // Verify .NET does NOT false-positive on plain "net"
    assert.deepEqual(
      matchSkillsAgainstText(['.NET'], [], 'Managed net revenue and neural net experiments.')
        .matched,
      [],
    );

    const evidence = extractSkillEvidence(['C++', 'C#', '.NET'], rawText);
    assert.ok(evidence.some((e) => e.matched_term.toLowerCase() === 'c++'));
    assert.ok(evidence.some((e) => e.matched_term.toLowerCase() === 'c#'));
    assert.ok(evidence.some((e) => e.matched_term.toLowerCase() === '.net'));

    const negExp = evaluateCandidateDetailed(
      makeCandidate({ experience_years: -3, skills: ['TypeScript'], raw_text: 'TypeScript dev' }),
      jobDescriptionSchema.parse({
        role: 'Backend',
        required_skills: ['TypeScript'],
        preferred_skills: [],
        experience_years: 4,
      }),
    );
    assert.ok(negExp.breakdown.experience_score >= 0);
    assert.ok(Number.isFinite(negExp.totalScore));
  });

  it('preserves all 20 active review links by evicting revoked/expired links first', async () => {
    await withPhase15(async ({ db, app, store }) => {
      seedJob(db, {
        id: JOB_ONE,
        status: 'active',
        jd: { role: 'Staff Eng', required_skills: ['TS'] },
      });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      const cid = '11111111-1111-4111-8111-111111111111';
      seedCandidate(db, { id: cid, userId: USER_ID, name: 'Ada Lovelace', email: 'ada@acme.io' });
      await store.upsertSessionCandidates([{ sessionId: SESSION_ONE, candidateId: cid }]);

      // Create 1st link and revoke it (so index 0 is revoked while 19 active links follow)
      const first = await request(app)
        .post(`/api/sessions/${SESSION_ONE}/review-links`)
        .send({ label: 'Revoked Old', candidate_ids: [cid], expires_in_hours: 24 })
        .expect(201);
      await request(app)
        .delete(`/api/sessions/${SESSION_ONE}/review-links/${String(first.body.id)}`)
        .expect(200);

      // Create 19 active links (total stored = 20: 19 active + 1 revoked)
      const oldestActive = await request(app)
        .post(`/api/sessions/${SESSION_ONE}/review-links`)
        .send({ label: 'Oldest Active', candidate_ids: [cid], expires_in_hours: 24 })
        .expect(201);
      for (let i = 0; i < 18; i += 1) {
        await request(app)
          .post(`/api/sessions/${SESSION_ONE}/review-links`)
          .send({ label: `Active ${i}`, candidate_ids: [cid], expires_in_hours: 24 })
          .expect(201);
      }

      // Now create the 20th active link -> MUST evict 'Revoked Old', NOT 'Oldest Active'!
      const newestActive = await request(app)
        .post(`/api/sessions/${SESSION_ONE}/review-links`)
        .send({ label: '20th Active', candidate_ids: [cid], expires_in_hours: 24 })
        .expect(201);

      const listRes = await request(app)
        .get(`/api/sessions/${SESSION_ONE}/review-links`)
        .expect(200);
      const links = listRes.body.links as Array<{ id: string; label: string; status: string }>;
      assert.equal(links.length, 20);
      assert.equal(links.filter((l) => l.status === 'active').length, 20);
      assert.ok(links.some((l) => l.id === oldestActive.body.id));
      assert.ok(links.some((l) => l.id === newestActive.body.id));
      assert.ok(!links.some((l) => l.id === first.body.id));
    });
  });

  it('keeps per-job duplicate application_ref, rejects corrupt PDF/DOCX magic bytes, and rolls back concurrent unpaid portal races', async () => {
    await withPhase15(
      async ({ db, store, paymentService }) => {
        const config = devConfig();
        const ingestionService = createIngestionService({
          config,
          store: createSqliteWorkspaceStore(db),
          embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
        });

        let releaseParseGate!: () => void;
        let waitingCount = 0;
        let gateOpen = false;
        const parseGate = new Promise<void>((resolve) => {
          releaseParseGate = () => {
            gateOpen = true;
            resolve();
          };
        });
        let slowMode = false;

        const portalService = createPortalService({
          config,
          queryStore: store,
          ingestionService,
          paymentService,
          // Uses REAL parseDocument for corrupt PDF / empty DOCX validation!
          parseResumeImpl: async (rawText) => {
            if (slowMode && !gateOpen) {
              waitingCount += 1;
              if (waitingCount >= 2) releaseParseGate();
              await parseGate;
            }
            return makeCandidate({
              candidate_id: '',
              name: 'Parsed',
              raw_text: rawText,
              skills: ['TypeScript'],
              source: 'public_portal',
            });
          },
          sendEmailImpl: async () => 'ℹ️ **Simulated**',
        });

        const app = express();
        app.use(jsonBodyParser);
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
          }),
        );
        app.use(notFoundHandler);
        app.use(errorHandler);

        seedJob(db, {
          id: JOB_ONE,
          status: 'active',
          jd: { role: 'Job One', required_skills: ['TypeScript'] },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
        seedJob(db, {
          id: JOB_TWO,
          status: 'active',
          jd: { role: 'Job Two', required_skills: ['TypeScript'] },
        });
        seedSession(db, { id: SESSION_TWO, jobId: JOB_TWO });

        const p1 = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);
        const p2 = await request(app)
          .put(`/api/sessions/${SESSION_TWO}/portal`)
          .send({ enabled: true, send_confirmation_email: false, custom_questions: [] })
          .expect(200);

        const tok1 = String(p1.body.token);
        const tok2 = String(p2.body.token);

        // Corrupt PDF, empty ZIP as .docx, and 0-byte TXT -> all 400, 0 credits burned
        const emptyZip = await new JSZip().generateAsync({ type: 'nodebuffer' });
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Corrupt Pdf')
          .field('email', 'cp@acme.io')
          .field('consent', 'true')
          .attach('resume', Buffer.from('%PDF-1.4\nnot actually a valid pdf xref table'), 'bad.pdf')
          .expect(400);
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Empty Docx')
          .field('email', 'ed@acme.io')
          .field('consent', 'true')
          .attach('resume', emptyZip, 'empty.docx')
          .expect(400);
        await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Zero Byte')
          .field('email', 'zb@acme.io')
          .field('consent', 'true')
          .attach('resume', Buffer.alloc(0), 'empty.txt')
          .expect(400);
        assert.equal(await paymentService.getUserCredits(USER_ID), 3);

        // Per-job duplicate application_ref check (Job 1 ref1 -> Job 2 ref2 -> resubmit Job 1 returns ref1!)
        const r1 = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Sam Multi')
          .field('email', 'sam@multi.io')
          .field('consent', 'true')
          .attach(
            'resume',
            Buffer.from('Sam Multi TypeScript engineer with 5 years experience.'),
            'sam.txt',
          )
          .expect(201);
        const r2 = await request(app)
          .post(`/api/public/jobs/${JOB_TWO}/apply?k=${tok2}`)
          .field('token', tok2)
          .field('name', 'Sam Multi')
          .field('email', 'sam@multi.io')
          .field('consent', 'true')
          .attach(
            'resume',
            Buffer.from('Sam Multi TypeScript engineer with 5 years experience.'),
            'sam.txt',
          )
          .expect(201);
        assert.notEqual(r1.body.application_ref, r2.body.application_ref);

        const r1Dup = await request(app)
          .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
          .field('token', tok1)
          .field('name', 'Sam Multi')
          .field('email', 'sam@multi.io')
          .field('consent', 'true')
          .attach(
            'resume',
            Buffer.from('Sam Multi TypeScript engineer with 5 years experience.'),
            'sam.txt',
          )
          .expect(201);
        assert.equal(r1Dup.body.application_ref, r1.body.application_ref);
        assert.equal(await paymentService.getUserCredits(USER_ID), 1);

        // Concurrent portal race with ONLY 1 credit remaining -> 1 succeeds (201), 1 fails (503) & is rolled back!
        slowMode = true;
        const [raceA, raceB] = await Promise.all([
          request(app)
            .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
            .field('token', tok1)
            .field('name', 'Racer One')
            .field('email', 'racer1@race.io')
            .field('consent', 'true')
            .attach(
              'resume',
              Buffer.from('Racer One unique resume about distributed TypeScript databases.'),
              'r1.txt',
            ),
          request(app)
            .post(`/api/public/jobs/${JOB_ONE}/apply?k=${tok1}`)
            .field('token', tok1)
            .field('name', 'Racer Two')
            .field('email', 'racer2@race.io')
            .field('consent', 'true')
            .attach(
              'resume',
              Buffer.from('Racer Two unique resume about cloud TypeScript compilers.'),
              'r2.txt',
            ),
        ]);

        const statuses = [raceA.status, raceB.status].sort();
        assert.deepEqual(statuses, [201, 503]);
        assert.equal(await paymentService.getUserCredits(USER_ID), 0);

        const finalCandidates = await store.listCandidates(USER_ID);
        // Sam Multi + exactly ONE racer = 2 total (loser rolled back cleanly!)
        assert.equal(finalCandidates.length, 2);
      },
      { credits: 3 },
    );
  });

  it('survives corrupt JSON blobs, keeps biasAudit selection_rate <= 1, isolates cross-job eval/CSV, cascades GDPR purge, and unwraps jd_structured for prep kits', async () => {
    await withPhase15(async ({ db, app, store, paymentService }) => {
      seedJob(db, {
        id: JOB_ONE,
        status: 'active',
        jd: {
          role: 'Principal Systems Engineer',
          required_skills: ['Rust', 'PostgreSQL'],
          responsibilities: ['Design storage engine'],
          rubric_history: { corrupt: true },
          review_links: 12345,
        },
      });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      seedJob(db, {
        id: JOB_TWO,
        status: 'active',
        jd: { role: 'Frontend Lead', required_skills: ['React'] },
      });
      seedSession(db, { id: SESSION_TWO, jobId: JOB_TWO });

      const cid = '22222222-2222-4222-8222-222222222221';
      seedCandidate(db, {
        id: cid,
        userId: USER_ID,
        name: 'Corrupt Resilient',
        email: 'cr@acme.io',
        metadata: {
          session_id: SESSION_ONE,
          session_ids: [SESSION_ONE, SESSION_TWO],
          hm_feedback: 'not-an-array',
          match_score: 55,
          rubric: { tech_score: 4, comm_score: 4, notes: 'meta note' },
        },
      });
      await store.upsertSessionCandidates([
        { sessionId: SESSION_ONE, candidateId: cid },
        { sessionId: SESSION_TWO, candidateId: cid },
      ]);
      await store.insertApplication({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        jobId: JOB_ONE,
        candidateId: cid,
        userId: USER_ID,
        matchScore: 60,
        matchReasoning: { rubric: { tech_score: 0, comm_score: 3, notes: 'job1 note' } },
        status: 'new',
      });
      await store.insertApplication({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
        jobId: JOB_TWO,
        candidateId: cid,
        userId: USER_ID,
        matchScore: 95,
        matchReasoning: { rubric: { tech_score: 5, comm_score: 5, notes: 'job2 note' } },
        status: 'shortlisted',
      });

      // Seed 2 unscored shortlisted applications -> biasAudit MUST ignore unscored apps in denominator!
      const unscored1 = '33333333-3333-4333-8333-333333333331';
      const unscored2 = '33333333-3333-4333-8333-333333333332';
      seedCandidate(db, {
        id: unscored1,
        userId: USER_ID,
        name: 'Unscored 1',
        email: 'u1@acme.io',
      });
      seedCandidate(db, {
        id: unscored2,
        userId: USER_ID,
        name: 'Unscored 2',
        email: 'u2@acme.io',
      });
      await store.insertApplication({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
        jobId: JOB_ONE,
        candidateId: unscored1,
        userId: USER_ID,
        matchScore: 0,
        matchReasoning: {},
        status: 'shortlisted',
      });
      await store.insertApplication({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
        jobId: JOB_ONE,
        candidateId: unscored2,
        userId: USER_ID,
        matchScore: 0,
        matchReasoning: {},
        status: 'shortlisted',
      });
      db.table('applications')
        .update({ match_score: null })
        .eq('id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
        .execute();
      db.table('applications')
        .update({ match_score: null })
        .eq('id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2')
        .execute();

      // Corrupt interview feedback shapes never crash
      await store.insertInterview({
        id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        applicationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
        candidateId: cid,
        userId: USER_ID,
        scheduledAt: new Date('2026-12-28T10:00:00.000Z'),
        durationMinutes: 45,
        mode: 'video',
        meetingLink: null,
        status: 'scheduled',
        feedback: '[]' as unknown as Record<string, unknown>,
      });

      // Session, rubric, and review endpoints survive corrupt blobs cleanly
      const sess = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
      assert.equal(sess.body.scheduled_interviews[0].prep_kit, null);
      await request(app).get(`/api/sessions/${SESSION_ONE}/rubric`).expect(200);
      await request(app).get(`/api/sessions/${SESSION_ONE}/review-links`).expect(200);

      // Cross-job ATS CSV export for SESSION_ONE reports Job 1 (60, new, tech=0), NOT Job 2 (95, shortlisted, tech=5)!
      const csvRes = await request(app)
        .post('/api/export/ats')
        .send({ format: 'csv', session_id: SESSION_ONE })
        .expect(200);
      assert.ok(
        csvRes.text.includes(',new,60,0,3,job1 note'),
        `unexpected CSV row: ${csvRes.text}`,
      );
      assert.ok(!csvRes.text.includes('job2 note'), `Job 2 leaked into Job 1 CSV: ${csvRes.text}`);

      // Cross-job saveEvaluation scoped to SESSION_ONE updates Job 1 ONLY (leaves Job 2 at shortlisted/95)!
      await request(app)
        .post('/api/candidates/evaluate')
        .send({
          candidate_id: cid,
          session_id: SESSION_ONE,
          tech_score: 2,
          comm_score: 4,
          notes: 'updated job1',
          status: 'reviewed',
        })
        .expect(200);
      const job1App = await store.getApplicationForCandidate(USER_ID, cid, JOB_ONE);
      const job2App = await store.getApplicationForCandidate(USER_ID, cid, JOB_TWO);
      assert.equal(job1App?.['status'], 'reviewed');
      assert.equal(job2App?.['status'], 'shortlisted');

      // biasAudit selection_rate must stay in [0, 1] (1 of 2 scored apps is shortlisted => 0.5, NOT 3/2 = 1.5!)
      const privacy = createPrivacyService({ queryStore: store });
      const audit = await privacy.biasAudit(USER_ID);
      assert.ok('metrics' in audit);
      assert.equal(audit.sample_size, 2);
      assert.equal(audit.metrics.selection_rate, 0.5);

      // Prep-kit unwraps jd_structured properly (passes real role & required_skills to LLM!)
      let capturedPrompt = '';
      const ivConfig = devConfig();
      const ivService = createInterviewService({
        config: { ...ivConfig, llm: { ...ivConfig.llm, geminiApiKey: 'test-key-for-spy' } },
        queryStore: store,
        paymentService,
        callLlmImpl: async (prompt) => {
          capturedPrompt = prompt;
          return {
            text: JSON.stringify({
              summary: 'Strong systems interview guide',
              focus_areas: ['Storage engines'],
              questions: [
                {
                  category: 'technical',
                  question: 'Explain WAL durability',
                  rationale: 'Tests core storage engine fundamentals',
                  strong_signal: 'Explains fsync and write ordering',
                  weak_signal: 'Vague caching answer',
                },
              ],
              time_allocation: [{ phase: 'Tech', minutes: 45, goal: 'Assess storage depth' }],
            }),
            provider: 'gemini',
            latencyMs: 1,
          };
        },
      });
      await ivService.generateStandalonePrepKit(
        {
          candidate_id: cid,
          session_id: SESSION_ONE,
          round_title: 'Deep Dive',
          duration_minutes: 45,
        },
        USER_ID,
      );
      assert.ok(
        capturedPrompt.includes('Principal Systems Engineer'),
        `missing role in prompt: ${capturedPrompt}`,
      );
      assert.ok(
        capturedPrompt.includes('Rust'),
        `missing required_skills in prompt: ${capturedPrompt}`,
      );
      assert.ok(
        capturedPrompt.includes('Design storage engine'),
        `missing responsibilities in prompt: ${capturedPrompt}`,
      );

      // Create review link referencing cid, submit HM feedback, then GDPR purge cid -> review link stays 200 without PII!
      const reviewSvc = createReviewService({ config: devConfig(), queryStore: store });
      const link = await reviewSvc.createReviewLink(USER_ID, SESSION_ONE, {
        label: 'GDPR Test',
        candidate_ids: [cid],
        expires_in_hours: 24,
        blind_mode: false,
        show_scores: true,
      });
      await reviewSvc.submitFeedback(JOB_ONE, {
        token: String(link['token']),
        candidate_id: cid,
        reviewer_name: 'HM',
        reviewer_email: 'hm@acme.io',
        decision: 'approve',
        comment: 'Nice',
      });
      assert.equal(await privacy.purgeCandidate(cid, USER_ID), true);
      const afterPurge = await reviewSvc.getPublicReview(JOB_ONE, String(link['token']));
      assert.deepEqual(afterPurge['candidates'], []);
    });
  });
});
