import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import request from 'supertest';

import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config/index.js';
import { FallbackDatabase } from '../src/db/fallback.js';
import { createSqlitePaymentStore } from '../src/db/payment-store.js';
import { createSqliteWorkspaceStore } from '../src/db/workspace-store.js';
import { IngestionService } from '../src/services/ingestion-service.js';
import { createPaymentService } from '../src/services/payment-service.js';
import { parseStructuredResume } from '../src/services/resume-parser.js';
import {
  CANDIDATE_ONE,
  USER_ID,
  seedCandidate,
  withPhase15,
} from './phase15-helpers.js';

function devConfig(): AppConfig {
  return loadConfig({
    USE_LOCAL_AUTH: 'true',
    LOCAL_DEV_USER_ID: USER_ID,
    GEMINI_API_KEY: '',
    GOOGLE_API_KEY: '',
  });
}

async function withIngestCreditsApp<T>(
  credits: number,
  fn: (ctx: { app: ReturnType<typeof createApp>; db: FallbackDatabase }) => Promise<T>,
): Promise<T> {
  const config = devConfig();
  const db = new FallbackDatabase(':memory:', config);
  try {
    db.table('users')
      .insert({
        id: USER_ID,
        email: `${USER_ID}@recruitai.local`,
        full_name: 'Lead Recruiter',
        role: 'recruiter',
        credits_balance: credits,
      })
      .execute();
    const store = createSqliteWorkspaceStore(db);
    const ingestionService = new IngestionService({
      config,
      store,
      embedTexts: async (texts) => texts.map((_, idx) => [idx + 1, 1]),
      parseDocumentImpl: async (input) =>
        typeof input === 'string' ? input : input.toString('utf8'),
      parseResumeImpl: (rawText, filename) => parseStructuredResume(rawText, filename),
    });
    const paymentService = createPaymentService({
      config,
      store: createSqlitePaymentStore(db),
    });
    const app = createApp({ config, ingestionService, paymentService });
    return await fn({ app, db });
  } finally {
    db.close();
  }
}

describe('end-to-end credit spending pipeline', () => {
  it('meters resume screening: deducts 1 credit per candidate and blocks at 0 credits', async () => {
    await withIngestCreditsApp(2, async ({ app }) => {
      const resumeA =
        'Alice Johnson is a senior backend engineer with 7 years in TypeScript, Node.js, and PostgreSQL.';
      const resumeB =
        'Bob Smith is a staff platform engineer with 9 years in Kubernetes, Go, and distributed systems.';
      const resumeC =
        'Carol Lee is a frontend architect with 6 years in React, Next.js, and GraphQL.';

      // Batch of 3 resumes with only 2 credits: first 2 succeed, 3rd fails with quota error (207)
      const batchRes = await request(app)
        .post('/api/ingest/upload')
        .attach('files', Buffer.from(resumeA), { filename: 'alice.txt', contentType: 'text/plain' })
        .attach('files', Buffer.from(resumeB), { filename: 'bob.txt', contentType: 'text/plain' })
        .attach('files', Buffer.from(resumeC), { filename: 'carol.txt', contentType: 'text/plain' })
        .expect(207);

      assert.equal(batchRes.body[0].status, 'success');
      assert.equal(batchRes.body[0].credits_remaining, 1);
      assert.equal(batchRes.body[1].status, 'success');
      assert.equal(batchRes.body[1].credits_remaining, 0);
      assert.equal(batchRes.body[2].status, 'failed');
      assert.match(String(batchRes.body[2].error), /quota/i);

      // Subsequent upload with 0 credits returns 402
      await request(app)
        .post('/api/ingest/upload')
        .attach('files', Buffer.from(resumeC), { filename: 'carol.txt', contentType: 'text/plain' })
        .expect(402);

      const statusRes = await request(app).get('/api/payments/status').expect(200);
      assert.equal(statusRes.body.credits_remaining, 0);

      const txRes = await request(app).get('/api/payments/transactions').expect(200);
      assert.equal(txRes.body.length, 2);
      assert.ok(
        (txRes.body as Array<{ reason: string; amount: number }>).every(
          (tx) => tx.amount === -1 && tx.reason.startsWith('Candidate resume screening:'),
        ),
      );
    });
  });

  it('meters AI Interview Prep Kit and candidate evaluation accurately', async () => {
    await withPhase15(
      async ({ app, db }) => {
        seedCandidate(db, {
          id: CANDIDATE_ONE,
          name: 'Deepa Nair',
          email: 'deepa@example.com',
          metadata: { matched_skills: ['Python'], gaps: ['Kafka'] },
        });

        // 1. Standalone prep kit -> 3 -> 2 credits
        const prepRes = await request(app)
          .post('/api/interviews/prep-kit')
          .send({ candidate_id: CANDIDATE_ONE, round_title: 'Backend Round', duration_minutes: 45 })
          .expect(200);
        assert.equal(prepRes.body.credits_remaining, 2);

        // 2. Evaluation -> 2 -> 1 credit
        const evalRes = await request(app)
          .post('/api/candidates/evaluate')
          .send({ candidate_id: CANDIDATE_ONE, tech_score: 5, comm_score: 4, notes: 'Solid' })
          .expect(200);
        assert.equal(evalRes.body.credits_remaining, 1);

        // 3. Outreach email -> 1 -> 0 credits
        const emailRes = await request(app)
          .post('/api/email/send')
          .send({
            recipient_email: 'deepa@example.com',
            subject: 'Next Steps',
            body: 'We would love to schedule a call.',
            candidate_id: CANDIDATE_ONE,
          })
          .expect(200);
        assert.equal(emailRes.body.credits_remaining, 0);

        // 4. Prep kit at 0 credits -> 402
        await request(app)
          .post('/api/interviews/prep-kit')
          .send({ candidate_id: CANDIDATE_ONE })
          .expect(402);

        // 5. Audit ledger has all 3 deductions in newest-first order
        const txRes = await request(app).get('/api/payments/transactions').expect(200);
        assert.equal(txRes.body.length, 3);
        assert.equal(txRes.body[0].balance_after, 0);
        assert.equal(txRes.body[1].balance_after, 1);
        assert.equal(txRes.body[2].balance_after, 2);
      },
      { credits: 3 },
    );
  });
});
