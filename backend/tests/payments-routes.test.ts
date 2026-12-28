import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';

import request from 'supertest';

import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config/index.js';
import { FallbackDatabase } from '../src/db/fallback.js';
import { createSqlitePaymentStore } from '../src/db/payment-store.js';
import { createSqliteWorkspaceQueryStore } from '../src/db/workspace-query-store.js';
import { PaymentService } from '../src/services/payment-service.js';

const JWT_SECRET = 'test-secret-key-that-is-at-least-32-bytes-long';

function devConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig({
    USE_LOCAL_AUTH: 'true',
    RAZORPAY_KEY_ID: '',
    RAZORPAY_KEY_SECRET: '',
    RAZORPAY_WEBHOOK_SECRET: '',
    ...overrides,
  });
}

function jwtConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig({
    USE_LOCAL_AUTH: 'false',
    SUPABASE_JWT_SECRET: JWT_SECRET,
    ...overrides,
  });
}

interface AppHarness {
  readonly app: ReturnType<typeof createApp>;
  readonly db: FallbackDatabase;
  readonly service: PaymentService;
  readonly config: AppConfig;
}

async function withApp<T>(
  fn: (harness: AppHarness) => Promise<T> | T,
  config: AppConfig = devConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const db = new FallbackDatabase(':memory:', config);
  try {
    const service = new PaymentService({
      config,
      store: createSqlitePaymentStore(db),
      fetchImpl,
      now: () => new Date('2026-11-14T10:00:00.000Z'),
    });
    const app = createApp({ config, paymentService: service });
    return await fn({ app, db, service, config });
  } finally {
    db.close();
  }
}

function capturedEvent(notes: Record<string, string> = {}) {
  return {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_route_1',
          order_id: 'order_route_1',
          notes: { user_id: notes.user_id ?? '', plan_id: notes.plan_id ?? 'starter' },
        },
      },
    },
  };
}

describe('GET /api/payments/plans', () => {
  it('is public and returns the three pricing tiers', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app).get('/api/payments/plans').expect(200);
      assert.equal(response.body.length, 3);
      assert.deepEqual(
        response.body.map((plan: { id: string }) => plan.id),
        ['starter', 'pro', 'agency'],
      );
      assert.equal(response.body[0].amount, 149900);
    }, jwtConfig());
  });
});

describe('payments authentication', () => {
  it('requires a bearer token on protected routes only', async () => {
    await withApp(async ({ app }) => {
      const order = await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'starter' })
        .expect(401);
      assert.equal(order.headers['www-authenticate'], 'Bearer');
      assert.deepEqual(order.body, {
        detail: 'Authentication required. Please log in to continue.',
      });

      await request(app).get('/api/payments/status').expect(401);
      await request(app).get('/api/payments/plans').expect(200);
    }, jwtConfig());
  });
});

describe('POST /api/payments/order', () => {
  it('returns the checkout contract expected by the frontend', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'starter' })
        .expect(200);

      assert.match(response.body.order_id, /^order_mock_[0-9a-f]{14}$/);
      assert.equal(response.body.amount, 149900);
      assert.equal(response.body.currency, 'INR');
      assert.equal(response.body.key_id, 'rzp_test_mock_key');
      assert.equal(response.body.plan_id, 'starter');
    });
  });

  it('maps an unknown plan to a 400 with the exact detail', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'enterprise' })
        .expect(400);
      assert.deepEqual(response.body, { detail: "Plan 'enterprise' does not exist." });
    });
  });

  it('validates the body like FastAPI', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app).post('/api/payments/order').send({}).expect(422);
      assert.equal(response.body.detail[0].type, 'missing');
      assert.deepEqual(response.body.detail[0].loc, ['body', 'plan_id']);
    });
  });
});

describe('POST /api/payments/verify', () => {
  it('activates the subscription and updates credits/status/transactions', async () => {
    await withApp(async ({ app }) => {
      const verify = await request(app)
        .post('/api/payments/verify')
        .send({
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 'mock_valid_signature',
          plan_id: 'starter',
        })
        .expect(200);

      assert.equal(verify.body.success, true);
      assert.equal(verify.body.message, 'Payment verified successfully. Subscription activated.');
      assert.equal(verify.body.status, 'active');
      assert.match(verify.body.subscription_id, /^sub_[0-9a-f]{12}$/);
      assert.equal(verify.body.plan_id, 'starter');
      assert.equal(verify.body.credits_remaining, 60);

      const status = await request(app).get('/api/payments/status').expect(200);
      assert.deepEqual(status.body, {
        user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
        plan_id: 'starter',
        status: 'active',
        credits_remaining: 60,
        current_period_end: '2026-12-14T10:00:00.000Z',
      });

      const transactions = await request(app).get('/api/payments/transactions').expect(200);
      assert.equal(transactions.body.length, 1);
      assert.match(transactions.body[0].id, /^tx_[0-9a-f]{12}$/);
      assert.equal(transactions.body[0].amount, 50);
      assert.equal(transactions.body[0].balance_after, 60);
      assert.equal(transactions.body[0].reason, 'Plan Upgrade: Starter Recruiter (+50 credits)');
    });
  });

  it('defaults the plan to starter when plan_id is omitted', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/verify')
        .send({
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 'mock_valid_signature',
        })
        .expect(200);
      assert.equal(response.body.plan_id, 'starter');
      assert.equal(response.body.credits_remaining, 60);
    });
  });

  it('rejects an invalid checkout signature', async () => {
    await withApp(
      async ({ app }) => {
        const response = await request(app)
          .post('/api/payments/verify')
          .send({
            razorpay_order_id: 'order_1',
            razorpay_payment_id: 'pay_1',
            razorpay_signature: 'deadbeef',
            plan_id: 'starter',
          })
          .expect(400);
        assert.deepEqual(response.body, {
          detail: 'Invalid payment signature. Verification failed.',
        });
      },
      devConfig({ RAZORPAY_KEY_SECRET: 'checkout-secret' }),
    );
  });

  it('returns 400 for an unknown plan after a valid signature', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/verify')
        .send({
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 'mock_valid_signature',
          plan_id: 'nope',
        })
        .expect(400);
      assert.deepEqual(response.body, { detail: "Plan 'nope' does not exist." });
    });
  });
});

describe('POST /api/payments/consume-credit', () => {
  it('deducts credits and returns the consumption result', async () => {
    await withApp(async ({ app, service }) => {
      await service.activateSubscription(
        'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
        'starter',
        'order_1',
        'pay_1',
      );

      const response = await request(app)
        .post('/api/payments/consume-credit')
        .send({ amount: 5, reason: 'candidate_analysis' })
        .expect(200);
      assert.deepEqual(response.body, {
        success: true,
        credits_remaining: 55,
        amount_deducted: 5,
        reason: 'candidate_analysis',
      });

      const defaults = await request(app).post('/api/payments/consume-credit').send({}).expect(200);
      assert.deepEqual(defaults.body, {
        success: true,
        credits_remaining: 54,
        amount_deducted: 1,
        reason: 'candidate_analysis',
      });
    });
  });

  it('returns HTTP 402 with a plain-string detail when credits are insufficient', async () => {
    await withApp(async ({ app, service }) => {
      await service.activateSubscription(
        'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
        'starter',
        'order_1',
        'pay_1',
      );

      const response = await request(app)
        .post('/api/payments/consume-credit')
        .send({ amount: 61 })
        .expect(402);
      assert.deepEqual(response.body, {
        detail: 'Insufficient credits. Remaining: 60, required: 61',
      });
    });
  });

  it('validates the amount with the Pydantic ge=1 rule', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/consume-credit')
        .send({ amount: 0 })
        .expect(422);
      assert.equal(response.body.detail[0].type, 'greater_than_equal');
      assert.deepEqual(response.body.detail[0].loc, ['body', 'amount']);
    });
  });
});

describe('POST /api/payments/webhook', () => {
  it('reports malformed JSON with its own 400 (not body-parser 422)', async () => {
    await withApp(async ({ app }) => {
      const webhook = await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .send('{"event":')
        .expect(400);
      assert.deepEqual(webhook.body, {
        detail: 'Invalid JSON payload in webhook body.',
      });

      // Other routes keep FastAPI's malformed-JSON 422.
      const order = await request(app)
        .post('/api/payments/order')
        .set('Content-Type', 'application/json')
        .send('{"plan_id":')
        .expect(422);
      assert.equal(order.body.detail[0].type, 'json_invalid');
    });
  });

  it('processes captured payments and activates the subscription', async () => {
    await withApp(async ({ app }) => {
      const event = capturedEvent({
        user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
      });
      const response = await request(app).post('/api/payments/webhook').send(event).expect(200);

      assert.deepEqual(response.body, {
        status: 'ok',
        received: true,
        result: {
          status: 'processed',
          event: 'payment.captured',
          subscription_activated: true,
          plan_id: 'starter',
          user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
          credits_remaining: 60,
        },
      });

      const status = await request(app).get('/api/payments/status').expect(200);
      assert.equal(status.body.credits_remaining, 60);
      assert.equal(status.body.plan_id, 'starter');
    });
  });

  it('accepts unsigned webhooks when no secret is configured', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/webhook')
        .send({ event: 'refund.created' })
        .expect(200);
      assert.deepEqual(response.body.result, { status: 'ignored', event: 'refund.created' });
    });
  });

  it('verifies the signature over the raw body when configured', async () => {
    const secret = 'webhook-secret';
    await withApp(
      async ({ app }) => {
        const event = capturedEvent({
          user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3',
        });
        const rawBody = JSON.stringify(event);

        const rejected = await request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', 'wrong')
          .send(rawBody)
          .expect(400);
        assert.deepEqual(rejected.body, { detail: 'Invalid webhook signature.' });

        const signature = createHmac('sha256', secret).update(rawBody).digest('hex');
        const accepted = await request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', signature)
          .send(rawBody)
          .expect(200);
        assert.equal(accepted.body.result.status, 'processed');
      },
      devConfig({ RAZORPAY_WEBHOOK_SECRET: secret }),
    );
  });

  it('returns skipped for activation events without notes', async () => {
    await withApp(async ({ app }) => {
      const response = await request(app)
        .post('/api/payments/webhook')
        .send({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1' } } } })
        .expect(200);
      assert.deepEqual(response.body.result, {
        status: 'skipped',
        event: 'payment.captured',
        reason: 'Missing user_id or plan_id in payload notes',
      });
    });
  });

  it('cancels a subscription from a cancellation webhook', async () => {
    await withApp(async ({ app }) => {
      const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
      await request(app)
        .post('/api/payments/webhook')
        .send(capturedEvent({ user_id: userId }))
        .expect(200);

      await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'subscription.cancelled',
          payload: { subscription: { entity: { notes: { user_id: userId } } } },
        })
        .expect(200);

      const status = await request(app).get('/api/payments/status').expect(200);
      assert.equal(status.body.status, 'canceled');
    });
  });

  it('logs one classified outcome without echoing payload data', async () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line?: unknown, ...rest: unknown[]) => {
      if (typeof line === 'string') lines.push(line);
      else original(line, ...rest);
    };

    try {
      await withApp(async ({ app }) => {
        await request(app)
          .post('/api/payments/webhook')
          .send(capturedEvent({ user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3' }))
          .expect(200);
      });
    } finally {
      console.log = original;
    }

    const record = lines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })
      .find((entry) => entry?.logger === 'recruitai.payments.webhook');

    assert.ok(record, 'missing webhook outcome log');
    assert.equal(record.action, 'payment.captured');
    assert.equal(record.outcome, 'processed');
    // The event carries a candidate/email-free Razorpay payload; the log must
    // still not copy the body or the notes map.
    assert.ok(!JSON.stringify(record).includes('pay_route_1'));
    assert.ok(!JSON.stringify(record).includes('notes'));
  });

  it('rejects missing webhook signature when RAZORPAY_WEBHOOK_SECRET is configured', async () => {
    await withApp(
      async ({ app }) => {
        const res = await request(app)
          .post('/api/payments/webhook')
          .send(capturedEvent({ user_id: 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3' }))
          .expect(400);
        assert.deepEqual(res.body, { detail: 'Missing webhook signature header.' });
      },
      devConfig({ RAZORPAY_WEBHOOK_SECRET: 'strict-webhook-secret' }),
    );
  });

  it('prevents plan_id tampering and wrong-user order verification', async () => {
    const secret = 'checkout-tamper-secret';
    await withApp(
      async ({ app, db }) => {
        const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
        // Persist a real Starter order (₹1,499) belonging to userId.
        db.table('payment_orders')
          .insert({
            id: '11111111-1111-4111-8111-111111111111',
            user_id: userId,
            plan_id: 'starter',
            amount: 149900,
            currency: 'INR',
            razorpay_order_id: 'order_tamper_1',
            status: 'created',
          })
          .execute();

        const validSig = createHmac('sha256', secret)
          .update('order_tamper_1|pay_tamper_1')
          .digest('hex');

        // Attacker tries to claim 'agency' while paying for 'starter' -> gets ONLY 'starter' (+50 credits)!
        const verified = await request(app)
          .post('/api/payments/verify')
          .send({
            razorpay_order_id: 'order_tamper_1',
            razorpay_payment_id: 'pay_tamper_1',
            razorpay_signature: validSig,
            plan_id: 'agency',
          })
          .expect(200);
        assert.equal(verified.body.plan_id, 'starter');
        assert.equal(verified.body.credits_remaining, 60);

        // Wrong-user order check
        db.table('payment_orders')
          .insert({
            id: '22222222-2222-4222-8222-222222222222',
            user_id: 'other-user-id',
            plan_id: 'agency',
            amount: 799900,
            currency: 'INR',
            razorpay_order_id: 'order_other_user',
            status: 'created',
          })
          .execute();
        const otherSig = createHmac('sha256', secret)
          .update('order_other_user|pay_other_user')
          .digest('hex');
        await request(app)
          .post('/api/payments/verify')
          .send({
            razorpay_order_id: 'order_other_user',
            razorpay_payment_id: 'pay_other_user',
            razorpay_signature: otherSig,
            plan_id: 'agency',
          })
          .expect(400);

        // mock_valid_signature rejected when secret is configured!
        await request(app)
          .post('/api/payments/verify')
          .send({
            razorpay_order_id: 'order_tamper_1',
            razorpay_payment_id: 'pay_fake_2',
            razorpay_signature: 'mock_valid_signature',
            plan_id: 'agency',
          })
          .expect(400);
      },
      devConfig({ RAZORPAY_KEY_SECRET: secret }),
    );
  });

  it('skips underpaid webhooks, marks failed orders, and deducts refunds atomically', async () => {
    const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
    await withApp(async ({ app, db }) => {
      // Seed an order for pro (₹3,999 = 399900 paise)
      db.table('payment_orders')
        .insert({
          id: '33333333-3333-4333-8333-333333333333',
          user_id: userId,
          plan_id: 'pro',
          amount: 399900,
          currency: 'INR',
          razorpay_order_id: 'order_life_1',
          status: 'created',
        })
        .execute();

      // Amount mismatch -> skipped
      const mismatch = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.captured',
          payload: {
            payment: {
              entity: {
                id: 'pay_life_bad',
                order_id: 'order_life_1',
                status: 'captured',
                amount: 100,
                currency: 'INR',
              },
            },
          },
        })
        .expect(200);
      assert.equal(mismatch.body.result.status, 'skipped');

      // Failed payment webhook marks order 'failed'
      await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.failed',
          payload: {
            payment: { entity: { id: 'pay_life_fail', order_id: 'order_life_1' } },
          },
        })
        .expect(200);
      const failedRow = db
        .table('payment_orders')
        .select('status')
        .eq('razorpay_order_id', 'order_life_1')
        .execute().data[0];
      assert.equal(failedRow?.status, 'failed');

      // Valid captured payment activates +250 credits (10 + 250 = 260)
      const ok = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.captured',
          payload: {
            payment: {
              entity: {
                id: 'pay_life_ok',
                order_id: 'order_life_1',
                status: 'captured',
                amount: 399900,
                currency: 'INR',
              },
            },
          },
        })
        .expect(200);
      assert.equal(ok.body.result.status, 'processed');
      assert.equal(ok.body.result.credits_remaining, 260);

      // Refund webhook deducts granted credits idempotently and marks order refunded
      const refundPayload = {
        event: 'refund.processed',
        payload: {
          refund: { entity: { id: 'rfnd_life_1', payment_id: 'pay_life_ok' } },
          payment: { entity: { id: 'pay_life_ok', order_id: 'order_life_1' } },
        },
      };
      const ref1 = await request(app).post('/api/payments/webhook').send(refundPayload).expect(200);
      assert.equal(ref1.body.result.status, 'processed');
      assert.equal(ref1.body.result.credits_deducted, 250);
      assert.equal(ref1.body.result.credits_remaining, 10);

      const ref2 = await request(app).post('/api/payments/webhook').send(refundPayload).expect(200);
      assert.equal(ref2.body.result.status, 'duplicate');
      assert.equal(ref2.body.result.credits_remaining, 10);

      const refundedRow = db
        .table('payment_orders')
        .select('status')
        .eq('razorpay_order_id', 'order_life_1')
        .execute().data[0];
      assert.equal(refundedRow?.status, 'refunded');
    });
  });

  it('creates orders for brand-new users and never drops live orders to mock on DB error', async () => {
    const newUserId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
    await withApp(async ({ app, db }) => {
      assert.equal(db.table('users').select('id').eq('id', newUserId).execute().data.length, 0);
      const res = await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'starter' })
        .expect(200);
      assert.equal(db.table('users').select('id').eq('id', newUserId).execute().data.length, 1);
      assert.equal(
        db.table('payment_orders').select().eq('razorpay_order_id', res.body.order_id).execute()
          .data.length,
        1,
      );
    });

    const db = new FallbackDatabase(':memory:', devConfig());
    try {
      const baseStore = createSqlitePaymentStore(db);
      const failingStore = {
        ...baseStore,
        async createPaymentOrder() {
          throw new Error('secret-db-password connection refused');
        },
      };
      const cfg = devConfig({ RAZORPAY_KEY_ID: 'rzp_test_live', RAZORPAY_KEY_SECRET: 'sec_live' });
      const liveService = new PaymentService({
        config: cfg,
        store: failingStore,
        fetchImpl: async () =>
          new Response(JSON.stringify({ id: 'order_live_999', amount: 149900, currency: 'INR' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      });
      const app = createApp({ config: cfg, paymentService: liveService });
      const res = await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'starter' })
        .expect(500);
      assert.ok(!JSON.stringify(res.body).includes('secret-db-password'));
      assert.ok(!JSON.stringify(res.body).includes('order_mock_'));
    } finally {
      db.close();
    }
  });

  it('rejects refunded orders on verify and checks live Razorpay capture in production', async () => {
    const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
    const secret = 'prod-checkout-secret';
    const prodConfig = loadConfig({
      ENVIRONMENT: 'production',
      USE_LOCAL_AUTH: 'false',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      SUPABASE_JWT_SECRET: JWT_SECRET,
      GEMINI_API_KEY: 'gemini-key',
      TAVILY_API_KEY: 'tavily-key',
      LLM_DATA_USE_MODE: 'zero_retention_verified',
      RAZORPAY_KEY_ID: 'rzp_live_test',
      RAZORPAY_KEY_SECRET: secret,
      RAZORPAY_WEBHOOK_SECRET: 'prod-webhook-secret',
    });

    const token = makeJwt(userId, JWT_SECRET);
    const makeSig = (orderId: string, payId: string) =>
      createHmac('sha256', secret).update(`${orderId}|${payId}`).digest('hex');

    // Refunded order rejected on /verify
    await withApp(
      async ({ app, db }) => {
        db.table('payment_orders')
          .insert({
            id: '44444444-4444-4444-8444-444444444444',
            user_id: userId,
            plan_id: 'pro',
            amount: 399900,
            currency: 'INR',
            razorpay_order_id: 'order_refunded_1',
            status: 'refunded',
          })
          .execute();
        await request(app)
          .post('/api/payments/verify')
          .send({
            razorpay_order_id: 'order_refunded_1',
            razorpay_payment_id: 'pay_refunded_1',
            razorpay_signature: makeSig('order_refunded_1', 'pay_refunded_1'),
          })
          .expect(400);
      },
      devConfig({ RAZORPAY_KEY_SECRET: secret }),
    );

    // Production /verify checks GET /v1/payments/:id for order_id, amount, currency, status=captured
    const cases: Array<{ body: Record<string, unknown>; expectedStatus: number; label: string }> = [
      {
        label: 'authorized (not captured)',
        body: { order_id: 'order_prod_1', amount: 399900, currency: 'INR', status: 'authorized' },
        expectedStatus: 400,
      },
      {
        label: 'amount mismatch',
        body: { order_id: 'order_prod_1', amount: 100, currency: 'INR', status: 'captured' },
        expectedStatus: 400,
      },
      {
        label: 'order_id mismatch',
        body: { order_id: 'order_other', amount: 399900, currency: 'INR', status: 'captured' },
        expectedStatus: 400,
      },
      {
        label: 'missing currency',
        body: { order_id: 'order_prod_1', amount: 399900, status: 'captured' },
        expectedStatus: 400,
      },
      {
        label: 'captured exact match',
        body: { order_id: 'order_prod_1', amount: 399900, currency: 'INR', status: 'captured' },
        expectedStatus: 200,
      },
    ];

    for (const tc of cases) {
      const db = new FallbackDatabase(':memory:', devConfig());
      try {
        db.table('payment_orders')
          .insert({
            id: '55555555-5555-4555-8555-555555555555',
            user_id: userId,
            plan_id: 'pro',
            amount: 399900,
            currency: 'INR',
            razorpay_order_id: 'order_prod_1',
            status: 'created',
          })
          .execute();
        const service = new PaymentService({
          config: prodConfig,
          store: createSqlitePaymentStore(db),
          fetchImpl: async (url) => {
            assert.match(String(url), /\/v1\/payments\/pay_prod_1$/);
            return new Response(JSON.stringify(tc.body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          },
        });
        const app = createApp({ config: prodConfig, paymentService: service });
        const res = await request(app)
          .post('/api/payments/verify')
          .set('Authorization', `Bearer ${token}`)
          .send({
            razorpay_order_id: 'order_prod_1',
            razorpay_payment_id: 'pay_prod_1',
            razorpay_signature: makeSig('order_prod_1', 'pay_prod_1'),
          });
        assert.equal(res.status, tc.expectedStatus, tc.label);
      } finally {
        db.close();
      }
    }
  });

  it('guards webhook order state, partial/full refunds, retries, redaction, and account purge', async () => {
    const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
    await withApp(async ({ app, db }) => {
      db.table('payment_orders')
        .insert({
          id: '66666666-6666-4666-8666-666666666666',
          user_id: userId,
          plan_id: 'pro',
          amount: 400000,
          currency: 'INR',
          razorpay_order_id: 'order_partial_1',
          status: 'created',
        })
        .execute();

      // order.paid without payment.id followed by payment.captured with payment.id credits ONLY ONCE
      const op = await request(app)
        .post('/api/payments/webhook')
        .send({
          id: 'evt_op_1',
          event: 'order.paid',
          payload: { order: { entity: { id: 'order_partial_1', amount: 400000, status: 'paid' } } },
        })
        .expect(200);
      assert.equal(op.body.result.status, 'processed');
      assert.equal(op.body.result.credits_remaining, 260);

      // Update stored payment_id so refund-by-payment-id lookup matches a real captured payment.
      db.table('payment_orders')
        .update({ razorpay_payment_id: 'pay_partial_1' })
        .eq('razorpay_order_id', 'order_partial_1')
        .execute();
      db.table('subscriptions')
        .update({ razorpay_payment_id: 'pay_partial_1' })
        .eq('user_id', userId)
        .execute();

      const dupCap = await request(app)
        .post('/api/payments/webhook')
        .send({
          id: 'evt_cap_1',
          event: 'payment.captured',
          payload: {
            payment: {
              entity: {
                id: 'pay_partial_1',
                order_id: 'order_partial_1',
                status: 'captured',
                amount: 400000,
                currency: 'INR',
              },
            },
          },
        })
        .expect(200);
      assert.equal(dupCap.body.result.credits_remaining, 260);

      // Delayed payment.failed must NOT overwrite a paid order back to failed
      await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.failed',
          payload: { payment: { entity: { id: 'pay_late_fail', order_id: 'order_partial_1' } } },
        })
        .expect(200);
      assert.equal(
        db
          .table('payment_orders')
          .select('status')
          .eq('razorpay_order_id', 'order_partial_1')
          .execute().data[0]?.status,
        'paid',
      );

      // Pending refund.created is ignored (does not revoke credits prematurely)
      const pendingRef = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'refund.created',
          payload: {
            refund: {
              entity: { id: 'rfnd_pending', payment_id: 'pay_partial_1', amount: 100000 },
            },
          },
        })
        .expect(200);
      assert.equal(pendingRef.body.result.status, 'ignored');
      assert.equal(
        db.table('users').select('credits_balance').eq('id', userId).execute().data[0]
          ?.credits_balance,
        260,
      );

      // Partial refund (50%) lookup by payment_id only deducts 125 credits, leaves order 'paid' & sub 'active'
      const partRef = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'refund.processed',
          payload: {
            refund: {
              entity: {
                id: 'rfnd_part_1',
                payment_id: 'pay_partial_1',
                amount: 200000,
                status: 'processed',
              },
            },
          },
        })
        .expect(200);
      assert.equal(partRef.body.result.status, 'processed');
      assert.equal(partRef.body.result.credits_deducted, 125);
      assert.equal(partRef.body.result.credits_remaining, 135);
      assert.equal(
        db
          .table('payment_orders')
          .select('status')
          .eq('razorpay_order_id', 'order_partial_1')
          .execute().data[0]?.status,
        'paid',
      );
      assert.equal(
        db.table('subscriptions').select('status').eq('user_id', userId).execute().data[0]?.status,
        'active',
      );

      // Full refund marks payment_orders='refunded' and subscriptions='refunded'
      const fullRef = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'refund.processed',
          payload: {
            refund: {
              entity: {
                id: 'rfnd_full_1',
                payment_id: 'pay_partial_1',
                amount: 400000,
                status: 'processed',
              },
            },
          },
        })
        .expect(200);
      assert.equal(fullRef.body.result.status, 'processed');
      assert.equal(fullRef.body.result.credits_remaining, 0);
      assert.equal(
        db
          .table('payment_orders')
          .select('status')
          .eq('razorpay_order_id', 'order_partial_1')
          .execute().data[0]?.status,
        'refunded',
      );
      assert.equal(
        db.table('subscriptions').select('status').eq('user_id', userId).execute().data[0]?.status,
        'refunded',
      );

      // Delayed payment.captured after refund is skipped
      const lateCap = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.captured',
          payload: {
            payment: {
              entity: { id: 'pay_after_refund', order_id: 'order_partial_1', amount: 400000 },
            },
          },
        })
        .expect(200);
      assert.equal(lateCap.body.result.status, 'skipped');

      // Delayed payment.failed after refund does not overwrite 'refunded'
      await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.failed',
          payload: {
            payment: { entity: { id: 'pay_after_ref_fail', order_id: 'order_partial_1' } },
          },
        })
        .expect(200);
      assert.equal(
        db
          .table('payment_orders')
          .select('status')
          .eq('razorpay_order_id', 'order_partial_1')
          .execute().data[0]?.status,
        'refunded',
      );

      // SQLite purgeUserAccount deletes all payment/billing rows for user
      const workspaceStore = createSqliteWorkspaceQueryStore(db, devConfig());
      await workspaceStore.purgeUserAccount(userId);
      assert.equal(
        db.table('payment_orders').select().eq('user_id', userId).execute().data.length,
        0,
      );
      assert.equal(
        db.table('subscriptions').select().eq('user_id', userId).execute().data.length,
        0,
      );
      assert.equal(
        db.table('credit_transactions').select().eq('user_id', userId).execute().data.length,
        0,
      );
      assert.equal(
        db.table('processed_events').select().eq('user_id', userId).execute().data.length,
        0,
      );
    });
  });

  it('releases webhook event fence on transient failure so Razorpay retry succeeds', async () => {
    const userId = 'e6cca9b2-49b8-4812-ac3a-3dfb770ea5a3';
    const db = new FallbackDatabase(':memory:', devConfig());
    try {
      const baseStore = createSqlitePaymentStore(db);
      let failOnce = true;
      const flakyStore = {
        ...baseStore,
        async activateSubscriptionAtomic(
          input: Parameters<NonNullable<typeof baseStore.activateSubscriptionAtomic>>[0],
        ) {
          if (failOnce) {
            failOnce = false;
            throw new Error('transient db glitch');
          }
          return baseStore.activateSubscriptionAtomic!(input);
        },
      };
      const service = new PaymentService({ config: devConfig(), store: flakyStore });
      const app = createApp({ config: devConfig(), paymentService: service });
      const payload = {
        id: 'evt_retry_1',
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_retry_1',
              order_id: 'order_retry_1',
              notes: { user_id: userId, plan_id: 'starter' },
            },
          },
        },
      };

      await request(app).post('/api/payments/webhook').send(payload).expect(500);
      const retry = await request(app).post('/api/payments/webhook').send(payload).expect(200);
      assert.equal(retry.body.result.status, 'processed');
      assert.equal(retry.body.result.credits_remaining, 60);
    } finally {
      db.close();
    }
  });

  it('rejects oversized payment inputs and out-of-range credit amounts with 422, and redacts /verify 500s', async () => {
    await withApp(async ({ app }) => {
      await request(app)
        .post('/api/payments/order')
        .send({ plan_id: 'a'.repeat(33) })
        .expect(422);
      await request(app)
        .post('/api/payments/verify')
        .send({
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 's'.repeat(129),
        })
        .expect(422);
      await request(app)
        .post('/api/payments/consume-credit')
        .send({ amount: 2_000_000 })
        .expect(422);
    });

    const db = new FallbackDatabase(':memory:', devConfig());
    try {
      const baseStore = createSqlitePaymentStore(db);
      const flakyStore = {
        ...baseStore,
        async getPaymentOrderByOrderId() {
          throw new Error('secret-db-password lookup crash');
        },
      };
      const service = new PaymentService({ config: devConfig(), store: flakyStore });
      const app = createApp({ config: devConfig(), paymentService: service });
      const res = await request(app)
        .post('/api/payments/verify')
        .send({
          razorpay_order_id: 'order_boom',
          razorpay_payment_id: 'pay_boom',
          razorpay_signature: 'mock_valid_signature',
        })
        .expect(500);
      assert.ok(!JSON.stringify(res.body).includes('secret-db-password'));
    } finally {
      db.close();
    }
  });
});

function makeJwt(sub: string, secret: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    sub,
    aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
    email: 'test@example.com',
  });
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}
