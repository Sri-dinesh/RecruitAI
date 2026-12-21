import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import request from 'supertest';

import type { InterviewScorecard } from '../src/schemas/interviews.js';
import { computeScorecardCalibration } from '../src/services/scorecard-calibration.js';
import {
  APPLICATION_ONE,
  CANDIDATE_ONE,
  devConfig,
  INTERVIEW_ONE,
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

function makeCard(overrides: Partial<InterviewScorecard> = {}): InterviewScorecard {
  return {
    id: 'sc-1',
    interviewer_name: 'Alice',
    interviewer_email: 'alice@acme.com',
    decision: 'hire',
    ratings: {
      technical_depth: 4,
      problem_solving: 4,
      architecture: 4,
      communication: 4,
      culture_collaboration: 4,
    },
    strengths: ['Clear thinking'],
    concerns: [],
    summary: 'Solid engineer.',
    submitted_at: '2026-12-21T10:00:00Z',
    updated_at: '2026-12-21T10:00:00Z',
    ...overrides,
  };
}

describe('computeScorecardCalibration (unit)', () => {
  it('returns Pending when empty and unanimous Strong Hire when aligned', () => {
    const empty = computeScorecardCalibration([]);
    assert.equal(empty.consensus_label, 'Pending');
    assert.equal(empty.disagreement_detected, false);

    const unanimous = computeScorecardCalibration([
      makeCard({ id: '1', decision: 'strong_hire' }),
      makeCard({ id: '2', decision: 'strong_hire', interviewer_email: 'bob@acme.com' }),
    ]);
    assert.equal(unanimous.consensus_label, 'Strong Hire');
    assert.equal(unanimous.disagreement_detected, false);
    assert.equal(unanimous.avg_overall, 4);
  });

  it('detects panel splits on decision rank divergence >= 2 and competency spread >= 3', () => {
    const splitDecision = computeScorecardCalibration([
      makeCard({ id: '1', decision: 'strong_hire' }),
      makeCard({ id: '2', decision: 'no_hire', interviewer_email: 'bob@acme.com' }),
    ]);
    assert.equal(splitDecision.disagreement_detected, true);
    assert.equal(splitDecision.consensus_label, 'Split Panel');
    assert.ok(splitDecision.disagreement_reasons.some((r) => r.includes('Decision split')));

    const wideComp = computeScorecardCalibration([
      makeCard({
        id: '1',
        decision: 'hire',
        ratings: {
          technical_depth: 5,
          problem_solving: 4,
          architecture: 4,
          communication: 4,
          culture_collaboration: 4,
        },
      }),
      makeCard({
        id: '2',
        decision: 'hire',
        interviewer_email: 'bob@acme.com',
        ratings: {
          technical_depth: 2,
          problem_solving: 4,
          architecture: 4,
          communication: 4,
          culture_collaboration: 4,
        },
      }),
    ]);
    assert.equal(wideComp.disagreement_detected, true);
    assert.equal(wideComp.consensus_label, 'Split Panel');
    assert.ok(wideComp.disagreement_reasons.some((r) => r.includes('Technical Depth spread')));
  });
});

describe('interview scorecards HTTP routes', () => {
  it('supports POST upsert, GET, DELETE, session rollup, 0 credits, GDPR status safety, and tenant isolation', async () => {
    await withPhase15(
      async ({ app, db, paymentService }) => {
        seedJob(db, { id: JOB_ONE, jd: { role: 'Staff Engineer' } });
        seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
        seedCandidate(db, {
          id: CANDIDATE_ONE,
          name: 'Ada Lovelace',
          metadata: { session_id: SESSION_ONE, status: 'interview_scheduled' },
        });
        seedApplication(db, {
          id: APPLICATION_ONE,
          jobId: JOB_ONE,
          candidateId: CANDIDATE_ONE,
          status: 'interview_scheduled',
        });
        db.table('interviews')
          .insert({
            id: INTERVIEW_ONE,
            application_id: APPLICATION_ONE,
            candidate_id: CANDIDATE_ONE,
            user_id: USER_ID,
            scheduled_at: '2026-12-22T10:00:00.000Z',
            duration_minutes: 45,
            mode: 'video',
            status: 'scheduled',
            feedback: JSON.stringify({ round_title: 'System Design' }),
          })
          .execute();

        // Invalid rating -> 422
        await request(app)
          .post(`/api/interviews/${INTERVIEW_ONE}/scorecards`)
          .send({
            interviewer_name: 'Alice',
            interviewer_email: 'alice@acme.com',
            decision: 'strong_hire',
            ratings: {
              technical_depth: 6,
              problem_solving: 5,
              architecture: 5,
              communication: 4,
              culture_collaboration: 4,
            },
            summary: 'Invalid rating test',
          })
          .expect(422);

        // First scorecard: Strong Hire
        const sc1 = await request(app)
          .post(`/api/interviews/${INTERVIEW_ONE}/scorecards`)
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
            strengths: ['Deep systems'],
            summary: 'Outstanding system design clarity.',
          })
          .expect(200);
        assert.equal(sc1.body.calibration.consensus_label, 'Strong Hire');

        // Second scorecard: No Hire -> Split Panel detected
        const sc2 = await request(app)
          .post(`/api/interviews/${INTERVIEW_ONE}/scorecards`)
          .send({
            interviewer_name: 'Bob',
            interviewer_email: 'bob@acme.com',
            decision: 'no_hire',
            ratings: {
              technical_depth: 2,
              problem_solving: 3,
              architecture: 2,
              communication: 4,
              culture_collaboration: 4,
            },
            concerns: ['Struggled with partitioning'],
            summary: 'Gaps in distributed failure modes.',
          })
          .expect(200);
        assert.equal(sc2.body.scorecards.length, 2);
        assert.equal(sc2.body.calibration.disagreement_detected, true);
        assert.equal(sc2.body.calibration.consensus_label, 'Split Panel');
        const bobId = String(sc2.body.scorecard.id);

        // Same email upserts instead of duplicating
        const sc2Updated = await request(app)
          .post(`/api/interviews/${INTERVIEW_ONE}/scorecards`)
          .send({
            interviewer_name: 'Bob Senior',
            interviewer_email: 'BOB@ACME.COM',
            decision: 'hire',
            ratings: {
              technical_depth: 4,
              problem_solving: 4,
              architecture: 4,
              communication: 4,
              culture_collaboration: 4,
            },
            summary: 'Revised after checking follow-up notes.',
          })
          .expect(200);
        assert.equal(sc2Updated.body.scorecards.length, 2);
        assert.equal(sc2Updated.body.calibration.disagreement_detected, false);
        assert.equal(sc2Updated.body.calibration.consensus_label, 'Strong Hire');

        // Credits untouched & GDPR status unchanged
        assert.equal(await paymentService.getUserCredits(USER_ID), 10);

        const detail = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
        const ada = (detail.body.resumes as Array<Record<string, unknown>>)[0]!;
        assert.equal(ada['status'], 'interview_scheduled');
        assert.equal(
          (ada['scorecard_calibration'] as { consensus_label: string }).consensus_label,
          'Strong Hire',
        );

        // Delete Bob's scorecard
        const afterDel = await request(app)
          .delete(`/api/interviews/${INTERVIEW_ONE}/scorecards/${bobId}`)
          .expect(200);
        assert.equal(afterDel.body.scorecards.length, 1);

        // Cross-tenant isolation
        await withPhase15(
          async ({ app: otherApp }) => {
            await request(otherApp)
              .get(`/api/interviews/${INTERVIEW_ONE}/scorecards`)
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
