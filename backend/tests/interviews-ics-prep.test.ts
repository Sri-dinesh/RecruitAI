import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import request from 'supertest';

import { buildInterviewIcs } from '../src/services/ics-generator.js';
import { sendEmailDraft, type EmailMessage } from '../src/tools/email-tool.js';
import {
  CANDIDATE_ONE,
  CANDIDATE_TWO,
  JOB_ONE,
  OTHER_USER_ID,
  SESSION_ONE,
  seedCandidate,
  seedJob,
  seedSession,
  withPhase15,
} from './phase15-helpers.js';

describe('RFC 5545 .ics calendar generator', () => {
  it('formats UTC timestamps, escapes special chars, and folds long lines', () => {
    const ics = buildInterviewIcs({
      uid: 'int-123',
      summary: 'System Design, Round 1; Team Lead',
      description: 'Line 1\nLine 2; very long note ' + 'x'.repeat(100),
      startAt: new Date('2026-12-25T14:30:00.000Z'),
      durationMinutes: 45,
      location: 'https://meet.google.com/abc-defg-hij',
      organizerEmail: 'recruiter@company.com',
      organizerName: 'Alex Recruiter',
      attendeeEmail: 'candidate@example.com',
      attendeeName: 'Jane Doe',
      now: new Date('2026-12-20T10:00:00.000Z'),
    });

    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /METHOD:REQUEST\r\n/);
    assert.match(ics, /UID:int-123@recruitai\.app\r\n/);
    assert.match(ics, /DTSTART:20261225T143000Z\r\n/);
    assert.match(ics, /DTEND:20261225T151500Z\r\n/);
    assert.match(ics, /SUMMARY:System Design\\, Round 1\\; Team Lead\r\n/);
    const unfolded = ics.replaceAll('\r\n ', '');
    assert.match(unfolded, /ATTENDEE;.*:mailto:candidate@example\.com/);
    assert.match(ics, /\r\nEND:VCALENDAR\r\n$/);

    for (const line of ics.split('\r\n')) {
      assert.ok(line.length <= 75, `Line exceeded 75 chars: ${line.length}`);
    }
  });

  it('passes attachments through sendEmailDraft when SMTP is configured', async () => {
    const sent: EmailMessage[] = [];
    const result = await sendEmailDraft(
      'Subject: Interview Invite\n\nSee attached calendar invite.',
      'cand@example.com',
      {
        config: {
          smtp: {
            server: 'smtp.example.com',
            port: 587,
            username: 'user@example.com',
            password: 'secret',
            sender: 'hiring@example.com',
          },
          outbound: {
            smtpConnectionTimeoutMs: 5000,
            smtpGreetingTimeoutMs: 5000,
            smtpSocketTimeoutMs: 5000,
          },
          resilience: { breakersEnabled: false },
        } as never,
        transport: {
          send: async (msg) => {
            sent.push(msg);
          },
        },
        attachments: [
          {
            filename: 'interview.ics',
            content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
            contentType: 'text/calendar; charset=utf-8; method=REQUEST',
          },
        ],
      },
    );

    assert.match(result, /Email sent successfully via SMTP/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.attachments?.[0]?.filename, 'interview.ics');
  });
});

describe('interviews API, .ics download, invite dispatch, and AI prep kit', () => {
  it('creates an interview with prep kit, advances candidate stage, downloads .ics, and sends invite', async () => {
    await withPhase15(async ({ app, db }) => {
      seedJob(db, {
        id: JOB_ONE,
        title: 'Senior Backend Engineer',
        jd: {
          role: 'Senior Backend Engineer',
          required_skills: ['TypeScript', 'PostgreSQL', 'Redis'],
          responsibilities: ['Design resilient distributed APIs'],
        },
      });
      seedSession(db, { id: SESSION_ONE, jobId: JOB_ONE });
      seedCandidate(db, {
        id: CANDIDATE_ONE,
        name: 'Priya Sharma',
        email: 'priya@example.com',
        metadata: {
          status: 'shortlisted',
          session_id: SESSION_ONE,
          skills: ['TypeScript', 'Node.js'],
          matched_skills: ['TypeScript'],
          gaps: ['Redis'],
          red_flags: ['Short tenure at previous startup'],
        },
      });

      const createRes = await request(app)
        .post('/api/interviews')
        .send({
          candidate_id: CANDIDATE_ONE,
          session_id: SESSION_ONE,
          scheduled_at: '2026-12-26T15:00:00.000Z',
          duration_minutes: 60,
          mode: 'video',
          round_title: 'System Design Round',
          meeting_link: 'https://meet.google.com/sys-design-1',
          notes: 'Probe Redis caching strategy',
          generate_prep_kit: true,
        })
        .expect(201);

      const interviewId = createRes.body.id as string;
      assert.ok(interviewId);
      assert.equal(createRes.body.mode, 'video');
      assert.equal(createRes.body.meeting_link, 'https://meet.google.com/sys-design-1');
      assert.equal(createRes.body.prep_kit.round_title, 'System Design Round');
      assert.equal(createRes.body.prep_kit.duration_minutes, 60);
      assert.ok(
        (createRes.body.prep_kit.questions as Array<{ category: string }>).some(
          (q) => q.category === 'gap_probe',
        ),
      );

      // Candidate pipeline stage automatically moved to interview_scheduled
      const sessionRes = await request(app).get(`/api/sessions/${SESSION_ONE}`).expect(200);
      const cand = (sessionRes.body.resumes as Array<Record<string, unknown>>)[0];
      assert.equal(cand?.status, 'interview_scheduled');
      assert.equal(
        (sessionRes.body.scheduled_interviews as Array<Record<string, unknown>>).length,
        1,
      );

      // Download .ics
      const icsRes = await request(app)
        .get(`/api/interviews/${interviewId}/ics?include_prep=true`)
        .expect(200);
      assert.match(String(icsRes.headers['content-type']), /text\/calendar/);
      assert.match(icsRes.text, /BEGIN:VCALENDAR/);
      assert.match(icsRes.text, /SUMMARY:System Design Round — Priya Sharma/);
      assert.match(icsRes.text.replaceAll('\r\n ', ''), /ATTENDEE;.*:mailto:priya@example\.com/);

      // Send invite email with .ics attachment (simulated SMTP)
      const inviteRes = await request(app)
        .post(`/api/interviews/${interviewId}/send-invite`)
        .send({ include_prep_summary: false })
        .expect(200);
      assert.equal(inviteRes.body.status, 'success');
      assert.equal(inviteRes.body.ics_filename, 'interview-priya-sharma.ics');

      // Mark completed -> advances candidate stage to interviewed
      const patchRes = await request(app)
        .patch(`/api/interviews/${interviewId}`)
        .send({ status: 'completed' })
        .expect(200);
      assert.equal(patchRes.body.status, 'completed');

      const sessionAfterComplete = await request(app)
        .get(`/api/sessions/${SESSION_ONE}`)
        .expect(200);
      const candCompleted = (
        sessionAfterComplete.body.resumes as Array<Record<string, unknown>>
      )[0];
      assert.equal(candCompleted?.status, 'interviewed');
    });
  });

  it('enforces tenant isolation on .ics download and generates standalone prep kits', async () => {
    await withPhase15(async ({ app, db }) => {
      seedCandidate(db, {
        id: CANDIDATE_ONE,
        name: 'Tenant One Cand',
        metadata: { matched_skills: ['Go'], gaps: ['Kubernetes'] },
      });
      seedCandidate(db, {
        id: CANDIDATE_TWO,
        userId: OTHER_USER_ID,
        name: 'Other Tenant Cand',
      });

      const prepRes = await request(app)
        .post('/api/interviews/prep-kit')
        .send({
          candidate_id: CANDIDATE_ONE,
          round_title: 'Platform Round',
          duration_minutes: 45,
        })
        .expect(200);
      assert.equal(prepRes.body.status, 'success');
      assert.equal(prepRes.body.prep_kit.generated_with, 'fallback');
      assert.ok((prepRes.body.prep_kit.questions as Array<unknown>).length >= 3);

      // Cannot generate prep kit for another tenant's candidate
      await request(app)
        .post('/api/interviews/prep-kit')
        .send({ candidate_id: CANDIDATE_TWO })
        .expect(404);

      // Non-existent interview returns 404 for .ics
      await request(app)
        .get('/api/interviews/00000000-0000-4000-8000-000000000999/ics')
        .expect(404);
    });
  });

  it('still builds .ics and sends invite if store.getUser fails due to schema drift', async () => {
    await withPhase15(async ({ app, db, store }) => {
      seedCandidate(db, {
        id: CANDIDATE_ONE,
        name: 'Schema Drift Cand',
        email: 'drift@example.com',
      });
      const created = await request(app)
        .post('/api/interviews')
        .send({
          candidate_id: CANDIDATE_ONE,
          scheduled_at: '2026-12-27T10:00:00.000Z',
          duration_minutes: 30,
          mode: 'video',
          round_title: 'Intro Call',
        })
        .expect(201);

      store.getUser = async () => {
        throw new Error('column "credits_balance" does not exist');
      };

      const icsRes = await request(app).get(`/api/interviews/${created.body.id}/ics`).expect(200);
      assert.match(icsRes.text, /SUMMARY:Intro Call — Schema Drift Cand/);

      const inviteRes = await request(app)
        .post(`/api/interviews/${created.body.id}/send-invite`)
        .send({})
        .expect(200);
      assert.equal(inviteRes.body.status, 'success');
    });
  });
});
