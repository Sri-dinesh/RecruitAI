import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import request from 'supertest';

import type { Candidate } from '../src/schemas/candidate.js';
import { jobDescriptionSchema } from '../src/schemas/jd.js';
import { analyzeJdRealityCheck } from '../src/services/jd-reality-check.js';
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

function makeCandidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    candidate_id: CANDIDATE_ONE,
    name: 'Test',
    raw_text: '',
    match_score: 50,
    matched_skills: null,
    gaps: null,
    experience_years: 2,
    red_flags: null,
    email: 't@example.com',
    phone: null,
    location: 'Remote',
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
    source: 'direct_upload',
    ...overrides,
  };
}

describe('analyzeJdRealityCheck (unit)', () => {
  it('handles empty candidate pool safely', () => {
    const jd = jobDescriptionSchema.parse({
      role: 'Engineer',
      required_skills: ['TypeScript'],
      experience_years: 5,
    });
    const report = analyzeJdRealityCheck(jd, []);
    assert.equal(report.total_candidates, 0);
    assert.equal(report.experience.pool_avg_years, 0);
    assert.equal(report.required_skills[0]?.match_rate_pct, 0);
  });

  it('detects bottleneck skills, exclusive drop counts, synonym matches, experience curve, and recommendations', () => {
    const jd = jobDescriptionSchema.parse({
      role: 'Senior Platform Engineer',
      required_skills: ['TypeScript', 'Kubernetes'],
      experience_years: 6,
    });
    const candidates = [
      makeCandidate({ candidate_id: 'c1', skills: ['ts', 'k8s'], experience_years: 4 }),
      makeCandidate({ candidate_id: 'c2', skills: ['TypeScript'], experience_years: 3 }),
      makeCandidate({ candidate_id: 'c3', skills: ['TypeScript'], experience_years: 2 }),
      makeCandidate({ candidate_id: 'c4', skills: ['TypeScript'], experience_years: 3 }),
      makeCandidate({ candidate_id: 'c5', skills: ['TypeScript'], experience_years: 3 }),
    ];

    const report = analyzeJdRealityCheck(jd, candidates, {
      min_experience_years: 5,
      must_have_skills: ['Kubernetes'],
      location_keywords: [],
      min_match_score: null,
    });

    const tsMetric = report.required_skills.find((m) => m.skill === 'TypeScript')!;
    const k8sMetric = report.required_skills.find((m) => m.skill === 'Kubernetes')!;
    assert.equal(tsMetric.matched_count, 5);
    assert.equal(k8sMetric.matched_count, 1); // matched via synonym 'k8s'
    assert.equal(k8sMetric.exclusive_drop_count, 4);
    assert.equal(k8sMetric.severity, 'bottleneck');

    assert.equal(report.experience.underqualified_pct, 100);
    assert.ok(report.recommendations.some((r) => r.type === 'lower_experience'));
    assert.ok(
      report.recommendations.some(
        (r) => r.type === 'move_skill_to_preferred' && r.skill === 'Kubernetes',
      ),
    );
    assert.ok(
      report.knockout_attrition.some((k) => k.rule === 'must_have_skills' && k.flagged_count === 4),
    );
  });
});

describe('JD insights HTTP routes', () => {
  it('supports reality-check GET and non-destructive one-click adjustments with 0 credits and tenant isolation', async () => {
    await withPhase15(
      async ({ app, db, paymentService }) => {
        seedJob(db, {
          id: JOB_ONE,
          jd: {
            role: 'Senior Frontend Engineer',
            required_skills: ['TypeScript', 'jQuery'],
            preferred_skills: [],
            experience_years: 6,
            public_portal: { enabled: true, token: 'keep-me-safe' },
            review_links: [
              {
                id: 'rl-1',
                label: 'Keep',
                token_hash: 'abc',
                expires_at: '2027-01-01T00:00:00Z',
                created_at: '2026-12-01T00:00:00Z',
              },
            ],
            rubric_weights: {
              technical: 40,
              experience: 20,
              architecture: 15,
              leadership: 15,
              education: 10,
            },
          },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
        seedCandidate(db, {
          id: CANDIDATE_ONE,
          name: 'Ada Lovelace',
          metadata: {
            session_id: SESSION_ONE,
            skills: ['TypeScript'],
            experience_years: 3,
            status: 'shortlisted',
            recruiter_notes: [
              {
                id: 'n1',
                content: 'Keep note',
                author: 'recruiter',
                created_at: '2026-12-01T00:00:00Z',
              },
            ],
          },
        });
        seedCandidate(db, {
          id: CANDIDATE_TWO,
          name: 'Grace Hopper',
          metadata: {
            session_id: SESSION_ONE,
            skills: ['TypeScript'],
            experience_years: 4,
            status: 'new',
          },
        });
        seedApplication(db, {
          id: APPLICATION_ONE,
          jobId: JOB_ONE,
          candidateId: CANDIDATE_ONE,
          matchScore: 45,
          reasoning: { rubric: { tech_score: 5, comm_score: 5, notes: 'Keep' } },
          status: 'shortlisted',
        });

        const initial = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/jd/reality-check`)
          .expect(200);
        assert.equal(initial.body.total_candidates, 2);
        const jq = (
          initial.body.required_skills as Array<{ skill: string; severity: string }>
        ).find((s) => s.skill === 'jQuery');
        assert.equal(jq?.severity, 'bottleneck');

        // Move jQuery -> Preferred
        const moved = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'move_skill_to_preferred', skill: 'jQuery' })
          .expect(200);
        assert.deepEqual(moved.body.jd_structured.required_skills, ['TypeScript']);
        assert.deepEqual(moved.body.jd_structured.preferred_skills, ['jQuery']);
        // Preserves portal, review links, rubric weights
        assert.equal(moved.body.jd_structured.public_portal.token, 'keep-me-safe');
        assert.equal(moved.body.jd_structured.review_links.length, 1);
        assert.equal(moved.body.jd_structured.rubric_weights.technical, 40);

        // Lower target experience -> 3 yrs
        const lowered = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/jd/apply-adjustment`)
          .send({ action: 'set_experience_years', experience_years: 3 })
          .expect(200);
        assert.equal(lowered.body.jd_structured.experience_years, 3);
        assert.equal(lowered.body.reality_check.experience.underqualified_pct, 0);

        // Credits untouched, candidate status + notes preserved
        assert.equal(await paymentService.getUserCredits(USER_ID), 10);
        const detail = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const ada = (detail.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === CANDIDATE_ONE,
        )!;
        assert.equal(ada['status'], 'shortlisted');
        assert.equal((ada['recruiter_notes'] as unknown[]).length, 1);

        // Cross-tenant isolation
        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp)
              .get(`/api/sessions/${SESSION_ONE}/jd/reality-check`)
              .expect(404);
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
