import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import request from 'supertest';

import {
  APPLICATION_ONE,
  CANDIDATE_ONE,
  CANDIDATE_TWO,
  JOB_ONE,
  OTHER_USER_ID,
  SESSION_ONE,
  seedApplication,
  seedCandidate,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

describe('pipeline stages, bulk transitions, and recruiter notes', () => {
  it('supports all 7 pipeline stages, records stage_history and rejection_reason, and rejects invalid stages', async () => {
    await withPhase15(async ({ app, db }) => {
      seedJob(db, { id: JOB_ONE });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      seedCandidate(db, {
        id: CANDIDATE_ONE,
        metadata: { status: 'new', session_id: SESSION_ONE },
      });
      seedApplication(db, {
        id: APPLICATION_ONE,
        jobId: JOB_ONE,
        candidateId: CANDIDATE_ONE,
        status: 'new',
      });

      await request(app)
        .patch(`/api/candidates/${CANDIDATE_ONE}/status`)
        .send({ status: 'bogus_stage' })
        .expect(422);

      await request(app)
        .patch(`/api/candidates/${CANDIDATE_ONE}/status`)
        .send({ status: 'interview_scheduled', session_id: SESSION_ONE })
        .expect(200);

      await request(app)
        .patch(`/api/candidates/${CANDIDATE_ONE}/status`)
        .send({
          status: 'rejected',
          session_id: SESSION_ONE,
          reason: 'Skills or stack mismatch',
        })
        .expect(200);

      const sessionAfterReject = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
      const candRejected = (sessionAfterReject.body.resumes as Array<Record<string, unknown>>)[0];
      assert.equal(candRejected?.status, 'rejected');
      assert.equal(candRejected?.rejection_reason, 'Skills or stack mismatch');
      assert.equal((candRejected?.stage_history as Array<unknown>).length, 2);

      // Moving out of rejected clears rejection_reason
      await request(app)
        .patch(`/api/candidates/${CANDIDATE_ONE}/status`)
        .send({ status: 'interviewed', session_id: SESSION_ONE })
        .expect(200);

      const sessionAfterMove = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
      const candMoved = (sessionAfterMove.body.resumes as Array<Record<string, unknown>>)[0];
      assert.equal(candMoved?.status, 'interviewed');
      assert.equal(candMoved?.rejection_reason, null);
      assert.equal((candMoved?.stage_history as Array<unknown>).length, 3);
    });
  });

  it('bulk updates candidate statuses and enforces GDPR Art. 22', async () => {
    await withPhase15(async ({ app, db }) => {
      seedCandidate(db, { id: CANDIDATE_ONE, metadata: { status: 'new' } });
      seedCandidate(db, { id: CANDIDATE_TWO, metadata: { status: 'new' } });

      await request(app)
        .post('/api/candidates/status/bulk')
        .send({
          candidate_ids: [CANDIDATE_ONE, CANDIDATE_TWO],
          status: 'rejected',
          actor: 'automated_agent',
        })
        .expect(403);

      const bulkRes = await request(app)
        .post('/api/candidates/status/bulk')
        .send({
          candidate_ids: [CANDIDATE_ONE, CANDIDATE_TWO, CANDIDATE_ONE],
          status: 'shortlisted',
        })
        .expect(200);

      assert.equal(bulkRes.body.status, 'success');
      assert.equal(bulkRes.body.new_status, 'shortlisted');
      assert.equal(bulkRes.body.updated_count, 2);
      assert.deepEqual(bulkRes.body.failed, []);

      const c1 = db.table('candidates').select().eq('id', CANDIDATE_ONE).execute().data[0];
      const c2 = db.table('candidates').select().eq('id', CANDIDATE_TWO).execute().data[0];
      assert.equal((c1?.metadata as Record<string, unknown>).status, 'shortlisted');
      assert.equal((c2?.metadata as Record<string, unknown>).status, 'shortlisted');
    });
  });

  it('adds recruiter notes scoped to the tenant and surfaces them on getSession', async () => {
    await withPhase15(async ({ app, db }) => {
      seedJob(db, { id: JOB_ONE });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      seedCandidate(db, { id: CANDIDATE_ONE, metadata: { session_id: SESSION_ONE } });
      seedCandidate(db, { id: CANDIDATE_TWO, userId: OTHER_USER_ID });

      // Other tenant's candidate cannot receive notes
      await request(app)
        .post(`/api/candidates/${CANDIDATE_TWO}/notes`)
        .send({ content: 'Cross-tenant note attempt' })
        .expect(404);

      const noteRes = await request(app)
        .post(`/api/candidates/${CANDIDATE_ONE}/notes`)
        .send({
          content: 'Great systems architecture answers in phone screen.',
          session_id: SESSION_ONE,
          author: 'Hiring Manager',
        })
        .expect(200);

      assert.equal(noteRes.body.status, 'success');
      assert.equal(
        noteRes.body.note.content,
        'Great systems architecture answers in phone screen.',
      );
      assert.equal(noteRes.body.note.author, 'Hiring Manager');
      assert.equal((noteRes.body.recruiter_notes as Array<unknown>).length, 1);

      const sessionRes = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
      const cand = (sessionRes.body.resumes as Array<Record<string, unknown>>)[0];
      assert.equal((cand?.recruiter_notes as Array<unknown>).length, 1);
    });
  });
});
