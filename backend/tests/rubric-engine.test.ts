import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import request from 'supertest';

import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import type { Candidate } from '../src/schemas/candidate.js';
import { jobDescriptionSchema } from '../src/schemas/jd.js';
import { DEFAULT_RUBRIC_WEIGHTS } from '../src/schemas/rubric.js';
import { createIngestionService } from '../src/services/ingestion-service.js';
import {
  calculate5PillarScore,
  evaluateCandidateDetailed,
  evaluateKnockoutRules,
  extractSkillEvidence,
} from '../src/services/matching.js';
import {
  APPLICATION_ONE,
  CANDIDATE_ONE,
  CANDIDATE_TWO,
  devConfig,
  JOB_ONE,
  OTHER_USER_ID,
  SESSION_ONE,
  SESSION_TWO,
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
    name: 'Test Candidate',
    raw_text: '',
    match_score: null,
    matched_skills: null,
    gaps: null,
    experience_years: 5,
    red_flags: null,
    email: 'test@example.com',
    phone: null,
    location: 'Remote - India',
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

const SAMPLE_JD = jobDescriptionSchema.parse({
  role: 'Senior Backend Engineer',
  required_skills: ['TypeScript', 'PostgreSQL', 'Kubernetes'],
  preferred_skills: ['Redis'],
  experience_years: 5,
});

describe('rubric matching engine (unit)', () => {
  it('keeps default weights mathematically identical to legacy calculate5PillarScore', () => {
    const cand = makeCandidate({
      skills: ['TypeScript', 'PostgreSQL', 'Redis'],
      experience_years: 4,
      raw_text: 'Built distributed microservices with caching and led agile teams.',
      education: ['B.Tech CS'],
      certifications: ['CKA'],
    });
    const matched = ['Typescript', 'Postgresql'];
    const legacy = calculate5PillarScore(cand, SAMPLE_JD, matched, ['Kubernetes']);
    const explicit = calculate5PillarScore(
      cand,
      SAMPLE_JD,
      matched,
      ['Kubernetes'],
      DEFAULT_RUBRIC_WEIGHTS,
    );
    assert.equal(explicit.totalScore, legacy.totalScore);
    assert.equal(explicit.breakdown.technical_score, legacy.breakdown.technical_score);
    assert.equal(explicit.breakdown.experience_score, legacy.breakdown.experience_score);
    assert.equal(explicit.breakdown.architecture_score, legacy.breakdown.architecture_score);
    assert.equal(explicit.breakdown.leadership_score, legacy.breakdown.leadership_score);
    assert.equal(explicit.breakdown.education_score, legacy.breakdown.education_score);
  });

  it('re-ranks candidates cleanly when switching between technical-heavy and leadership-heavy weights', () => {
    const ic = makeCandidate({
      candidate_id: CANDIDATE_ONE,
      name: 'IC Builder',
      skills: ['TypeScript', 'PostgreSQL', 'Kubernetes', 'Redis'],
      experience_years: 3,
      raw_text: 'Deep TypeScript, PostgreSQL, Kubernetes implementation.',
    });
    const lead = makeCandidate({
      candidate_id: CANDIDATE_TWO,
      name: 'Tech Lead',
      skills: ['TypeScript'],
      experience_years: 10,
      raw_text:
        'Spearheaded cross-functional agile teams, mentored engineers, managed stakeholders, delivered scalable architecture and distributed microservices infrastructure.',
      education: ['MS Computer Science'],
      certifications: ['AWS SA'],
    });

    const techHeavy = {
      technical: 60,
      experience: 10,
      architecture: 10,
      leadership: 10,
      education: 10,
    };
    const leadHeavy = {
      technical: 10,
      experience: 30,
      architecture: 20,
      leadership: 30,
      education: 10,
    };

    const icTech = evaluateCandidateDetailed({ ...ic }, SAMPLE_JD, {
      weights: techHeavy,
    }).totalScore;
    const leadTech = evaluateCandidateDetailed({ ...lead }, SAMPLE_JD, {
      weights: techHeavy,
    }).totalScore;
    assert.ok(icTech > leadTech, `expected IC (${icTech}) > Lead (${leadTech}) under tech-heavy`);

    const icLead = evaluateCandidateDetailed({ ...ic }, SAMPLE_JD, {
      weights: leadHeavy,
    }).totalScore;
    const leadLead = evaluateCandidateDetailed({ ...lead }, SAMPLE_JD, {
      weights: leadHeavy,
    }).totalScore;
    assert.ok(leadLead > icLead, `expected Lead (${leadLead}) > IC (${icLead}) under lead-heavy`);
    assert.ok(icTech <= 97 && leadLead <= 97);
  });

  it('evaluates knockout rules deterministically with synonym awareness and GDPR non-auto-reject', () => {
    const cand = makeCandidate({
      skills: ['ts', 'postgres', 'k8s'],
      experience_years: 3,
      location: 'Bengaluru, India',
      raw_text: 'Production k8s clusters using ts and postgres.',
    });

    const result = evaluateKnockoutRules(
      cand,
      {
        min_experience_years: 5,
        must_have_skills: ['TypeScript', 'Kubernetes', 'GraphQL'],
        location_keywords: ['Remote', 'Hyderabad'],
        min_match_score: 75,
      },
      68,
    );

    assert.equal(result.passed, false);
    assert.equal(result.status, 'flagged');
    assert.equal(result.checks.length, 4);
    const mustHaveCheck = result.checks.find((c) => c.rule === 'must_have_skills');
    assert.ok(mustHaveCheck);
    assert.equal(mustHaveCheck.passed, false);
    assert.ok(mustHaveCheck.detail.includes('GraphQL'));
    assert.ok(!mustHaveCheck.detail.includes('TypeScript'));
    assert.ok(!mustHaveCheck.detail.includes('Kubernetes'));
  });

  it('extracts bounded verbatim resume evidence snippets including synonyms', () => {
    const rawText =
      'Senior engineer who designed k8s deployment pipelines across multi-region clusters. Also led TypeScript API migrations for 12 services.';
    const evidence = extractSkillEvidence(['Kubernetes', 'TypeScript'], rawText);
    assert.ok(evidence.length >= 2);
    const k8sSnippet = evidence.find((s) => s.skill === 'Kubernetes');
    assert.ok(k8sSnippet);
    assert.equal(k8sSnippet.matched_term.toLowerCase(), 'k8s');
    assert.ok(k8sSnippet.excerpt.includes('k8s'));
    assert.equal(extractSkillEvidence(['Kubernetes'], '').length, 0);
  });
});

describe('rubric calibration HTTP routes', () => {
  it('supports GET, dry-run preview (non-mutating), PUT (0 credits, preserves notes/status), and reset', async () => {
    await withPhase15(
      async ({ app, db, paymentService }) => {
        seedJob(db, {
          id: JOB_ONE,
          jd: {
            role: 'Senior Backend Engineer',
            required_skills: ['TypeScript', 'PostgreSQL', 'Kubernetes'],
            preferred_skills: ['Redis'],
            experience_years: 5,
          },
        });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
        seedSession(db, { id: SESSION_TWO, jobId: null });

        seedCandidate(db, {
          id: CANDIDATE_ONE,
          name: 'Ada Lovelace',
          rawResumeText:
            'Built scalable distributed microservices with TypeScript, PostgreSQL, and Kubernetes for 6 years. Mentored 5 engineers.',
          metadata: {
            session_id: SESSION_ONE,
            skills: ['TypeScript', 'PostgreSQL', 'Kubernetes'],
            experience_years: 6,
            location: 'Remote',
            status: 'shortlisted',
            recruiter_notes: [
              {
                id: 'n1',
                content: 'Strong system thinker',
                author: 'recruiter',
                created_at: '2026-12-01T00:00:00Z',
              },
            ],
            rubric: { tech_score: 5, comm_score: 4, notes: 'Keep this rating' },
          },
        });
        seedCandidate(db, {
          id: CANDIDATE_TWO,
          name: 'Grace Hopper',
          rawResumeText: 'Worked on TypeScript frontend systems for 2 years in Austin.',
          metadata: {
            session_id: SESSION_ONE,
            skills: ['TypeScript'],
            experience_years: 2,
            location: 'Austin, TX',
            status: 'new',
          },
        });
        seedApplication(db, {
          id: APPLICATION_ONE,
          jobId: JOB_ONE,
          candidateId: CANDIDATE_ONE,
          matchScore: 72,
          reasoning: { rubric: { tech_score: 5, comm_score: 4, notes: 'Keep this rating' } },
          status: 'shortlisted',
        });

        // 404 when session has no job
        await request(app).get(`/api/sessions/${SESSION_TWO}/rubric`).expect(404);

        // Initial GET returns default balanced weights v1
        const initial = await request(app).get(`/api/sessions/${SESSION_ONE}/rubric`).expect(200);
        assert.equal(initial.body.rubric_version, 1);
        assert.deepEqual(initial.body.weights, DEFAULT_RUBRIC_WEIGHTS);
        assert.equal(initial.body.summary.total_candidates, 2);

        // 422 when weights do not sum to 100
        await request(app)
          .put(`/api/sessions/${SESSION_ONE}/rubric`)
          .send({
            weights: {
              technical: 50,
              experience: 20,
              architecture: 15,
              leadership: 15,
              education: 10,
            },
          })
          .expect(422);

        const proposedWeights = {
          technical: 50,
          experience: 20,
          architecture: 15,
          leadership: 10,
          education: 5,
        };
        const proposedKnockout = {
          min_experience_years: 4,
          must_have_skills: ['TypeScript', 'Kubernetes'],
          location_keywords: ['Remote'],
          min_match_score: 50,
        };

        // Preview simulates changes WITHOUT mutating DB
        const preview = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/rubric/preview`)
          .send({ weights: proposedWeights, knockout_rules: proposedKnockout })
          .expect(200);
        assert.equal(preview.body.summary.total_candidates, 2);
        assert.equal(preview.body.summary.passed_count, 1);
        assert.equal(preview.body.summary.flagged_count, 1);
        assert.equal(preview.body.summary.newly_flagged_count, 1);

        const afterPreview = await request(app)
          .get(`/api/sessions/${SESSION_ONE}/rubric`)
          .expect(200);
        assert.equal(afterPreview.body.rubric_version, 1);

        // Apply persists v2, updates breakdown/knockout/evidence, preserves status/notes/ratings, 0 credits burned
        const applied = await request(app)
          .put(`/api/sessions/${SESSION_ONE}/rubric`)
          .send({
            weights: proposedWeights,
            knockout_rules: proposedKnockout,
            note: 'HM requested higher tech & k8s bar',
          })
          .expect(200);
        assert.equal(applied.body.rubric_version, 2);
        assert.equal(applied.body.history.length, 1);
        assert.equal(applied.body.history[0].note, 'HM requested higher tech & k8s bar');
        assert.equal(applied.body.summary.passed_count, 1);
        assert.equal(applied.body.summary.flagged_count, 1);

        const creditsAfter = await paymentService.getUserCredits(USER_ID);
        assert.equal(creditsAfter, 10);

        // Verify GET /api/sessions/:id returns additive breakdown/knockout/evidence and preserves status + notes + manual rating
        const detail = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const ada = (detail.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === CANDIDATE_ONE,
        );
        const grace = (detail.body.resumes as Array<Record<string, unknown>>).find(
          (r) => r['candidate_id'] === CANDIDATE_TWO,
        );
        assert.ok(ada);
        assert.ok(grace);
        assert.equal(ada['status'], 'shortlisted');
        assert.equal(ada['rubric_version'], 2);
        assert.equal((ada['knockout_evaluation'] as { status: string }).status, 'passed');
        assert.ok(
          Array.isArray(ada['skill_evidence']) && (ada['skill_evidence'] as unknown[]).length > 0,
        );
        assert.equal((ada['recruiter_notes'] as unknown[]).length, 1);

        // GDPR Art. 22: Grace is flagged, NEVER auto-rejected!
        assert.equal(grace['status'], 'new');
        assert.equal((grace['knockout_evaluation'] as { status: string }).status, 'flagged');

        // Confirm manual rubric star rating wasn't wiped in applications.match_reasoning
        const appRow = db
          .table('applications')
          .select('match_reasoning')
          .eq('id', APPLICATION_ONE)
          .execute().data[0] as { match_reasoning: string | Record<string, unknown> };
        const reasoning =
          typeof appRow.match_reasoning === 'string'
            ? (JSON.parse(appRow.match_reasoning) as Record<string, unknown>)
            : appRow.match_reasoning;
        assert.deepEqual(reasoning['rubric'], {
          tech_score: 5,
          comm_score: 4,
          notes: 'Keep this rating',
        });

        // Reset restores defaults and increments version to v3
        const reset = await request(app)
          .post(`/api/sessions/${SESSION_ONE}/rubric/reset`)
          .expect(200);
        assert.equal(reset.body.rubric_version, 3);
        assert.deepEqual(reset.body.weights, DEFAULT_RUBRIC_WEIGHTS);
        assert.equal(reset.body.summary.flagged_count, 0);
        assert.equal(reset.body.history.length, 2);

        // Cross-tenant isolation: another user cannot read this session's rubric
        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp).get(`/api/sessions/${SESSION_ONE}/rubric`).expect(404);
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

  it('auto-scores newly ingested candidates using the job saved custom rubric and knockout rules', async () => {
    await withPhase15(async ({ db }) => {
      seedJob(db, {
        id: JOB_ONE,
        jd: {
          role: 'Platform Engineer',
          required_skills: ['TypeScript', 'Kubernetes'],
          experience_years: 4,
          rubric_weights: {
            technical: 60,
            experience: 10,
            architecture: 10,
            leadership: 10,
            education: 10,
          },
          knockout_rules: {
            min_experience_years: 5,
            must_have_skills: ['Kubernetes'],
            location_keywords: [],
            min_match_score: null,
          },
          rubric_version: 4,
        },
      });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });

      const ingestion = createIngestionService({
        config: devConfig(),
        store: createSqliteWorkspaceStore(db),
        embedTexts: async (texts) => texts.map(() => new Array<number>(384).fill(0)),
      });

      const ingested = await ingestion.ingestCandidateObject(
        makeCandidate({
          candidate_id: '',
          name: 'New Applicant',
          email: 'new@example.com',
          skills: ['TypeScript'],
          experience_years: 3,
          raw_text: 'Developed TypeScript services for three years.',
        }),
        USER_ID,
        SESSION_ONE,
      );

      const appRows = db
        .table('applications')
        .select('match_reasoning')
        .eq('candidate_id', ingested.candidate_id)
        .execute().data as Array<{ match_reasoning: string | Record<string, unknown> }>;
      assert.equal(appRows.length, 1);
      const rawReasoning = appRows[0]!.match_reasoning;
      const reasoning =
        typeof rawReasoning === 'string'
          ? (JSON.parse(rawReasoning) as Record<string, unknown>)
          : rawReasoning;
      assert.equal(reasoning['rubric_version'], 4);
      assert.equal((reasoning['knockout_evaluation'] as { status: string }).status, 'flagged');
      assert.deepEqual(
        (reasoning['score_breakdown'] as { weights: Record<string, number> }).weights,
        {
          technical: 60,
          experience: 10,
          architecture: 10,
          leadership: 10,
          education: 10,
        },
      );
    });
  });
});
