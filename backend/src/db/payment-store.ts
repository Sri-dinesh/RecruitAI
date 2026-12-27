import { randomUUID } from 'node:crypto';

import { and, desc, eq, gte, notInArray, sql } from 'drizzle-orm';

import { getConfig, type AppConfig } from '../config/index.js';
import { getDb, type Database } from './client.js';
import { getFallbackDatabase, type FallbackDatabase } from './fallback.js';
import {
  creditTransactions,
  paymentOrders,
  processedEvents,
  subscriptions,
  users,
} from './schema.js';

/**
 * Narrow data-access contract used by `services/payment-service.ts`.
 *
 * The Python payment service talks to Supabase directly. Keeping every query
 * behind this store gives the same behavior on the primary Drizzle/PostgreSQL
 * path and the SQLite fallback, with one place per table that knows how rows
 * are written.
 *
 * Two deliberate porting notes:
 *
 * - Python writes `sub_…`/`tx_…` string ids, while the PostgreSQL schema
 *   declares UUID primary keys. The Drizzle implementation therefore maps a
 *   non-UUID id to a generated UUID; the public `subscription_id` returned by
 *   `/verify` keeps the original `sub_…` value. (Python's Supabase upsert would
 *   fail on those ids, so this preserves the API contract while making the
 *   audit rows durable.)
 * - Subscriptions are consolidated to one row per user, matching the SQLite
 *   fallback's `subscriptions(user_id)` upsert priority and the "latest
 *   subscription" lookup.
 */

/** Database timestamps arrive as `Date` (Drizzle) or ISO text (SQLite). */
export type TimestampValue = Date | string | null;

export interface SubscriptionUpsert {
  readonly id: string;
  readonly userId: string;
  readonly planId: string;
  readonly status: string;
  readonly razorpayOrderId: string | null;
  readonly razorpayPaymentId: string | null;
  readonly razorpaySubscriptionId?: string | null;
  readonly currentPeriodStart: TimestampValue;
  readonly currentPeriodEnd: TimestampValue;
  readonly createdAt: TimestampValue;
}

export type SubscriptionRecord = SubscriptionUpsert;

export interface CreditTransactionInsert {
  readonly id: string;
  readonly userId: string;
  readonly amount: number;
  readonly balanceAfter: number;
  readonly reason: string;
  readonly createdAt: TimestampValue;
}

export type CreditTransactionRecord = CreditTransactionInsert;

/** Caller-supplied ledger fields; the store fills `userId`, `amount` and `balanceAfter`. */
export type CreditDeduction = Pick<CreditTransactionInsert, 'id' | 'reason' | 'createdAt'>;

export interface UserInsert {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly role: string;
  readonly creditsBalance: number;
}

/** Idempotency key claimed before a payment verify/webhook grants credits. */
export interface ProcessedEventInsert {
  readonly id: string;
  readonly kind: 'verify' | 'webhook';
  readonly userId: string | null;
  readonly expiresAt: Date;
}

export type PaymentOrderStatus = 'created' | 'paid' | 'failed' | 'refunded';

export interface PaymentOrderRecord {
  readonly id: string;
  readonly userId: string;
  readonly planId: string;
  readonly amount: number;
  readonly currency: string;
  readonly razorpayOrderId: string;
  readonly razorpayPaymentId: string | null;
  readonly status: PaymentOrderStatus;
  readonly paidAt: TimestampValue;
  readonly createdAt: TimestampValue;
}

export interface AtomicActivationInput {
  readonly eventId: string;
  readonly eventKind: 'verify' | 'webhook';
  readonly expiresAt: Date;
  readonly subscription: SubscriptionUpsert;
  readonly creditsToAdd: number;
  readonly transactionId: string;
  readonly transactionReason: string;
  readonly nowIso: string;
}

export interface AtomicActivationResult {
  readonly applied: boolean;
  readonly creditsBalance: number;
}

export interface AtomicRefundInput {
  readonly eventId: string;
  readonly expiresAt: Date;
  readonly userId: string;
  readonly razorpayOrderId: string | null;
  readonly razorpayPaymentId: string | null;
  readonly creditsToDeduct: number;
  readonly isFullRefund?: boolean;
  readonly transactionId: string;
  readonly transactionReason: string;
  readonly nowIso: string;
}

export interface AtomicRefundResult {
  readonly applied: boolean;
  readonly deducted: number;
  readonly creditsBalance: number;
}

export interface PaymentStore {
  /** Current credit balance, or `undefined` when the user row is missing. */
  getCreditsBalance(userId: string): Promise<number | undefined>;
  /** Most recently created subscription for the tenant. */
  getLatestSubscription(userId: string): Promise<SubscriptionRecord | undefined>;
  /** Insert or replace the tenant's subscription row. */
  saveSubscription(record: SubscriptionUpsert): Promise<void>;
  userExists(userId: string): Promise<boolean>;
  updateCreditsBalance(userId: string, balance: number): Promise<void>;
  /**
   * Atomically deduct `amount` from the tenant balance and append the matching
   * ledger row in one transaction. Returns the resulting balance, or
   * `undefined` when the user row is missing or the balance does not cover the
   * spend. The conditional read-inside-write is what prevents two concurrent
   * consumers from both spending the same credits.
   */
  consumeCreditsAtomic(
    userId: string,
    amount: number,
    entry: CreditDeduction,
  ): Promise<number | undefined>;
  insertUser(record: UserInsert): Promise<void>;
  insertCreditTransaction(record: CreditTransactionInsert): Promise<void>;
  listCreditTransactions(userId: string, limit: number): Promise<CreditTransactionRecord[]>;
  cancelSubscriptions(userId: string): Promise<void>;
  /**
   * Atomically claim an idempotency key. Returns `true` when this caller won
   * the claim and may grant credits; `false` when a previous verify/webhook
   * already processed the same payment or event.
   */
  claimProcessedEvent(record: ProcessedEventInsert): Promise<boolean>;
  /** Persist a newly created Razorpay order for authoritative server-side verification. */
  createPaymentOrder?(record: PaymentOrderRecord): Promise<void>;
  /** Look up an order by its Razorpay order id. */
  getPaymentOrderByOrderId?(razorpayOrderId: string): Promise<PaymentOrderRecord | undefined>;
  /** Look up an order by its Razorpay payment id (for refund webhooks lacking order_id). */
  getPaymentOrderByPaymentId?(razorpayPaymentId: string): Promise<PaymentOrderRecord | undefined>;
  /** Delete a claimed idempotency key when downstream processing failed transiently. */
  releaseProcessedEvent?(eventId: string): Promise<void>;
  /** Update the status (and optional payment id) of a persisted payment order. */
  updatePaymentOrderStatus?(
    razorpayOrderId: string,
    status: PaymentOrderStatus,
    razorpayPaymentId?: string | null,
    paidAt?: TimestampValue,
  ): Promise<void>;
  /**
   * Atomically claim the idempotency fence, save the subscription, increment
   * `users.credits_balance` in SQL, record the ledger row, and mark the order paid.
   */
  activateSubscriptionAtomic?(input: AtomicActivationInput): Promise<AtomicActivationResult>;
  /**
   * Atomically claim the refund fence, deduct up to `creditsToDeduct` (clamped at 0),
   * record the ledger row, and mark the order refunded.
   */
  processRefundAtomic?(input: AtomicRefundInput): Promise<AtomicRefundResult>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PostgreSQL `uuid` columns cannot store the public `sub_…`/`tx_…` ids. */
function uuidOrGenerated(id: string): string {
  return UUID_PATTERN.test(id) ? id : randomUUID();
}

/** SQLite reports a duplicate primary key as a UNIQUE constraint failure. */
function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed') || message.includes('PRIMARY KEY');
}

function asDate(value: TimestampValue): Date | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

function toIso(value: TimestampValue): string | null {
  if (value === null) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : value;
}

function drizzleSubscription(row: {
  id: string;
  userId: string;
  planId: string;
  status: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  razorpaySubscriptionId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  createdAt: Date;
}): SubscriptionRecord {
  return {
    id: row.id,
    userId: row.userId,
    planId: row.planId,
    status: row.status,
    razorpayOrderId: row.razorpayOrderId,
    razorpayPaymentId: row.razorpayPaymentId,
    razorpaySubscriptionId: row.razorpaySubscriptionId,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    createdAt: row.createdAt,
  };
}

/** Primary path: Drizzle queries against PostgreSQL. */
export function createDrizzlePaymentStore(db: Database): PaymentStore {
  return {
    async getCreditsBalance(userId) {
      const rows = await db
        .select({ creditsBalance: users.creditsBalance })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const value = rows[0]?.creditsBalance;
      return value === undefined || value === null ? undefined : Number(value);
    },

    async getLatestSubscription(userId) {
      const rows = await db
        .select({
          id: subscriptions.id,
          userId: subscriptions.userId,
          planId: subscriptions.planId,
          status: subscriptions.status,
          razorpayOrderId: subscriptions.razorpayOrderId,
          razorpayPaymentId: subscriptions.razorpayPaymentId,
          razorpaySubscriptionId: subscriptions.razorpaySubscriptionId,
          currentPeriodStart: subscriptions.currentPeriodStart,
          currentPeriodEnd: subscriptions.currentPeriodEnd,
          createdAt: subscriptions.createdAt,
        })
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .orderBy(desc(subscriptions.createdAt))
        .limit(1);
      return rows[0] ? drizzleSubscription(rows[0]) : undefined;
    },

    async saveSubscription(record) {
      const existing = await db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.userId, record.userId))
        .limit(1);

      const values = {
        planId: record.planId,
        status: record.status,
        razorpayOrderId: record.razorpayOrderId,
        razorpayPaymentId: record.razorpayPaymentId,
        razorpaySubscriptionId: record.razorpaySubscriptionId ?? null,
        currentPeriodStart: asDate(record.currentPeriodStart),
        currentPeriodEnd: asDate(record.currentPeriodEnd),
        updatedAt: new Date(),
      };

      if (existing[0]) {
        await db.update(subscriptions).set(values).where(eq(subscriptions.id, existing[0].id));
        return;
      }

      await db.insert(subscriptions).values({
        id: uuidOrGenerated(record.id),
        userId: record.userId,
        ...values,
        createdAt: asDate(record.createdAt) ?? new Date(),
      });
    },

    async userExists(userId) {
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return rows.length > 0;
    },

    async updateCreditsBalance(userId, balance) {
      await db.update(users).set({ creditsBalance: balance }).where(eq(users.id, userId));
    },

    async consumeCreditsAtomic(userId, amount, entry) {
      return db.transaction(async (tx) => {
        // One conditional UPDATE is the whole race guard: concurrent callers
        // either match `credits_balance >= amount` and get a distinct row lock,
        // or match nothing and receive `undefined` rather than going negative.
        const rows = await tx
          .update(users)
          .set({ creditsBalance: sql`${users.creditsBalance} - ${amount}` })
          .where(and(eq(users.id, userId), gte(users.creditsBalance, amount)))
          .returning({ creditsBalance: users.creditsBalance });

        const balance = rows[0]?.creditsBalance;
        if (balance === undefined || balance === null) {
          return undefined;
        }

        await tx.insert(creditTransactions).values({
          id: uuidOrGenerated(entry.id),
          userId,
          amount: -amount,
          balanceAfter: Number(balance),
          reason: entry.reason,
          createdAt: asDate(entry.createdAt) ?? new Date(),
        });
        return Number(balance);
      });
    },

    async insertUser(record) {
      await db.insert(users).values({
        id: record.id,
        email: record.email,
        fullName: record.fullName,
        role: record.role,
        creditsBalance: record.creditsBalance,
      });
    },

    async insertCreditTransaction(record) {
      await db.insert(creditTransactions).values({
        id: uuidOrGenerated(record.id),
        userId: record.userId,
        amount: record.amount,
        balanceAfter: record.balanceAfter,
        reason: record.reason,
        createdAt: asDate(record.createdAt) ?? new Date(),
      });
    },

    async listCreditTransactions(userId, limit) {
      const rows = await db
        .select({
          id: creditTransactions.id,
          userId: creditTransactions.userId,
          amount: creditTransactions.amount,
          balanceAfter: creditTransactions.balanceAfter,
          reason: creditTransactions.reason,
          createdAt: creditTransactions.createdAt,
        })
        .from(creditTransactions)
        .where(eq(creditTransactions.userId, userId))
        .orderBy(desc(creditTransactions.createdAt))
        .limit(limit);
      return rows;
    },

    async cancelSubscriptions(userId) {
      await db
        .update(subscriptions)
        .set({ status: 'canceled', updatedAt: new Date() })
        .where(eq(subscriptions.userId, userId));
    },

    async claimProcessedEvent(record) {
      const inserted = await db
        .insert(processedEvents)
        .values({
          id: record.id,
          kind: record.kind,
          userId: record.userId,
          expiresAt: record.expiresAt,
        })
        .onConflictDoNothing({ target: processedEvents.id })
        .returning({ id: processedEvents.id });
      return inserted.length > 0;
    },

    async createPaymentOrder(record) {
      // Ensure the user row exists before inserting payment_orders (FK user_id -> users.id).
      await db
        .insert(users)
        .values({
          id: record.userId,
          email: `${record.userId}@recruitai.local`,
          fullName: 'Recruiter',
          role: 'recruiter',
          creditsBalance: 10,
        })
        .onConflictDoNothing({ target: users.id });

      await db
        .insert(paymentOrders)
        .values({
          id: uuidOrGenerated(record.id),
          userId: record.userId,
          planId: record.planId,
          amount: record.amount,
          currency: record.currency,
          razorpayOrderId: record.razorpayOrderId,
          razorpayPaymentId: record.razorpayPaymentId,
          status: record.status,
          paidAt: asDate(record.paidAt),
          createdAt: asDate(record.createdAt) ?? new Date(),
        })
        .onConflictDoNothing({ target: paymentOrders.razorpayOrderId });
    },

    async getPaymentOrderByOrderId(razorpayOrderId) {
      const rows = await db
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.razorpayOrderId, razorpayOrderId))
        .limit(1);
      const row = rows[0];
      if (!row) return undefined;
      return {
        id: row.id,
        userId: row.userId,
        planId: row.planId,
        amount: Number(row.amount),
        currency: row.currency,
        razorpayOrderId: row.razorpayOrderId,
        razorpayPaymentId: row.razorpayPaymentId,
        status: row.status as PaymentOrderStatus,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
      };
    },

    async getPaymentOrderByPaymentId(razorpayPaymentId) {
      const rows = await db
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.razorpayPaymentId, razorpayPaymentId))
        .limit(1);
      const row = rows[0];
      if (!row) return undefined;
      return {
        id: row.id,
        userId: row.userId,
        planId: row.planId,
        amount: Number(row.amount),
        currency: row.currency,
        razorpayOrderId: row.razorpayOrderId,
        razorpayPaymentId: row.razorpayPaymentId,
        status: row.status as PaymentOrderStatus,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
      };
    },

    async releaseProcessedEvent(eventId) {
      await db.delete(processedEvents).where(eq(processedEvents.id, eventId));
    },

    async updatePaymentOrderStatus(razorpayOrderId, status, razorpayPaymentId, paidAt) {
      const whereClause =
        status === 'failed'
          ? and(
              eq(paymentOrders.razorpayOrderId, razorpayOrderId),
              notInArray(paymentOrders.status, ['paid', 'refunded']),
            )
          : eq(paymentOrders.razorpayOrderId, razorpayOrderId);
      await db
        .update(paymentOrders)
        .set({
          status,
          ...(razorpayPaymentId !== undefined ? { razorpayPaymentId } : {}),
          ...(paidAt !== undefined ? { paidAt: asDate(paidAt) } : {}),
          updatedAt: new Date(),
        })
        .where(whereClause);
    },

    async activateSubscriptionAtomic(input) {
      const { subscription } = input;
      return db.transaction(async (tx) => {
        const claimed = await tx
          .insert(processedEvents)
          .values({
            id: input.eventId,
            kind: input.eventKind,
            userId: subscription.userId,
            expiresAt: input.expiresAt,
          })
          .onConflictDoNothing({ target: processedEvents.id })
          .returning({ id: processedEvents.id });

        if (claimed.length === 0) {
          const currentRows = await tx
            .select({ creditsBalance: users.creditsBalance })
            .from(users)
            .where(eq(users.id, subscription.userId))
            .limit(1);
          return {
            applied: false,
            creditsBalance: Number(currentRows[0]?.creditsBalance ?? 10),
          };
        }

        // Second replay fence at the order level: blocks double-crediting even if
        // two webhook events carry different payment keys for the same order.
        if (subscription.razorpayOrderId) {
          const orderRows = await tx
            .select({ userId: paymentOrders.userId, status: paymentOrders.status })
            .from(paymentOrders)
            .where(eq(paymentOrders.razorpayOrderId, subscription.razorpayOrderId))
            .for('update')
            .limit(1);
          const orderRow = orderRows[0];
          if (orderRow) {
            if (orderRow.userId !== subscription.userId) {
              throw new Error('Order ownership mismatch.');
            }
            if (orderRow.status === 'paid' || orderRow.status === 'refunded') {
              const currentRows = await tx
                .select({ creditsBalance: users.creditsBalance })
                .from(users)
                .where(eq(users.id, subscription.userId))
                .limit(1);
              return {
                applied: false,
                creditsBalance: Number(currentRows[0]?.creditsBalance ?? 10),
              };
            }
          }
        }

        // Ensure user row exists before atomic credit increment.
        await tx
          .insert(users)
          .values({
            id: subscription.userId,
            email: `${subscription.userId}@recruitai.local`,
            fullName: 'Recruiter',
            role: 'recruiter',
            creditsBalance: 10,
          })
          .onConflictDoNothing({ target: users.id });

        const updatedUsers = await tx
          .update(users)
          .set({ creditsBalance: sql`${users.creditsBalance} + ${input.creditsToAdd}` })
          .where(eq(users.id, subscription.userId))
          .returning({ creditsBalance: users.creditsBalance });
        const newBalance = Number(updatedUsers[0]?.creditsBalance ?? input.creditsToAdd);

        const existingSub = await tx
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(eq(subscriptions.userId, subscription.userId))
          .limit(1);
        const subValues = {
          planId: subscription.planId,
          status: subscription.status,
          razorpayOrderId: subscription.razorpayOrderId,
          razorpayPaymentId: subscription.razorpayPaymentId,
          razorpaySubscriptionId: subscription.razorpaySubscriptionId ?? null,
          currentPeriodStart: asDate(subscription.currentPeriodStart),
          currentPeriodEnd: asDate(subscription.currentPeriodEnd),
          updatedAt: new Date(),
        };
        if (existingSub[0]) {
          await tx
            .update(subscriptions)
            .set(subValues)
            .where(eq(subscriptions.id, existingSub[0].id));
        } else {
          await tx.insert(subscriptions).values({
            id: uuidOrGenerated(subscription.id),
            userId: subscription.userId,
            ...subValues,
            createdAt: asDate(subscription.createdAt) ?? new Date(),
          });
        }

        await tx.insert(creditTransactions).values({
          id: uuidOrGenerated(input.transactionId),
          userId: subscription.userId,
          amount: input.creditsToAdd,
          balanceAfter: newBalance,
          reason: input.transactionReason,
          createdAt: asDate(input.nowIso) ?? new Date(),
        });

        if (subscription.razorpayOrderId) {
          await tx
            .update(paymentOrders)
            .set({
              status: 'paid',
              razorpayPaymentId: subscription.razorpayPaymentId,
              paidAt: asDate(input.nowIso) ?? new Date(),
              updatedAt: new Date(),
            })
            .where(eq(paymentOrders.razorpayOrderId, subscription.razorpayOrderId));
        }

        return { applied: true, creditsBalance: newBalance };
      });
    },

    async processRefundAtomic(input) {
      return db.transaction(async (tx) => {
        const claimed = await tx
          .insert(processedEvents)
          .values({
            id: input.eventId,
            kind: 'webhook',
            userId: input.userId,
            expiresAt: input.expiresAt,
          })
          .onConflictDoNothing({ target: processedEvents.id })
          .returning({ id: processedEvents.id });

        if (claimed.length === 0) {
          const currentRows = await tx
            .select({ creditsBalance: users.creditsBalance })
            .from(users)
            .where(eq(users.id, input.userId))
            .limit(1);
          return {
            applied: false,
            deducted: 0,
            creditsBalance: Number(currentRows[0]?.creditsBalance ?? 0),
          };
        }

        // Lock the user row FOR UPDATE so concurrent spends/grants cannot race.
        const currentRows = await tx
          .select({ creditsBalance: users.creditsBalance })
          .from(users)
          .where(eq(users.id, input.userId))
          .for('update')
          .limit(1);
        const currentBalance = Number(currentRows[0]?.creditsBalance ?? 0);
        const deducted = Math.max(0, Math.min(currentBalance, input.creditsToDeduct));
        const newBalance = currentBalance - deducted;

        let finalBalance = newBalance;
        if (currentRows[0]) {
          const updatedUsers = await tx
            .update(users)
            .set({ creditsBalance: sql`GREATEST(0, ${users.creditsBalance} - ${deducted})` })
            .where(eq(users.id, input.userId))
            .returning({ creditsBalance: users.creditsBalance });
          if (updatedUsers[0]?.creditsBalance !== undefined) {
            finalBalance = Number(updatedUsers[0].creditsBalance);
          }
        }

        await tx.insert(creditTransactions).values({
          id: uuidOrGenerated(input.transactionId),
          userId: input.userId,
          amount: -deducted,
          balanceAfter: finalBalance,
          reason: input.transactionReason,
          createdAt: asDate(input.nowIso) ?? new Date(),
        });

        if (input.razorpayOrderId && input.isFullRefund !== false) {
          await tx
            .update(paymentOrders)
            .set({ status: 'refunded', updatedAt: new Date() })
            .where(eq(paymentOrders.razorpayOrderId, input.razorpayOrderId));
        }

        if (input.isFullRefund && input.razorpayPaymentId) {
          await tx
            .update(subscriptions)
            .set({ status: 'refunded', updatedAt: new Date() })
            .where(
              and(
                eq(subscriptions.userId, input.userId),
                eq(subscriptions.razorpayPaymentId, input.razorpayPaymentId),
              ),
            );
        }

        return { applied: true, deducted, creditsBalance: finalBalance };
      });
    },
  };
}

/** Fallback path: the same contract over the local SQLite database. */
export function createSqlitePaymentStore(db: FallbackDatabase): PaymentStore {
  return {
    async getCreditsBalance(userId) {
      const rows = db
        .table('users')
        .select('credits_balance')
        .eq('id', userId)
        .limit(1)
        .execute().data;
      const value = rows[0]?.credits_balance;
      return value === undefined || value === null ? undefined : Number(value);
    },

    async getLatestSubscription(userId) {
      const rows = db
        .table('subscriptions')
        .select()
        .eq('user_id', userId)
        .order('created_at', true)
        .limit(1)
        .execute().data;
      const row = rows[0];
      if (!row) {
        return undefined;
      }
      return {
        id: String(row.id),
        userId: String(row.user_id),
        planId: String(row.plan_id),
        status: String(row.status),
        razorpayOrderId: (row.razorpay_order_id as string | null | undefined) ?? null,
        razorpayPaymentId: (row.razorpay_payment_id as string | null | undefined) ?? null,
        razorpaySubscriptionId: (row.razorpay_subscription_id as string | null | undefined) ?? null,
        currentPeriodStart: (row.current_period_start as string | null | undefined) ?? null,
        currentPeriodEnd: (row.current_period_end as string | null | undefined) ?? null,
        createdAt: (row.created_at as string | null | undefined) ?? null,
      };
    },

    async saveSubscription(record) {
      const existing = db
        .table('subscriptions')
        .select('id')
        .eq('user_id', record.userId)
        .limit(1)
        .execute().data[0];

      const values = {
        plan_id: record.planId,
        status: record.status,
        razorpay_order_id: record.razorpayOrderId,
        razorpay_payment_id: record.razorpayPaymentId,
        razorpay_subscription_id: record.razorpaySubscriptionId ?? null,
        current_period_start: toIso(record.currentPeriodStart),
        current_period_end: toIso(record.currentPeriodEnd),
        updated_at: new Date().toISOString(),
      };

      if (existing) {
        db.table('subscriptions').update(values).eq('id', String(existing.id)).execute();
        return;
      }

      db.table('subscriptions')
        .insert({
          id: record.id,
          user_id: record.userId,
          ...values,
          created_at: toIso(record.createdAt) ?? new Date().toISOString(),
        })
        .execute();
    },

    async userExists(userId) {
      return db.table('users').select('id').eq('id', userId).limit(1).execute().data.length > 0;
    },

    async updateCreditsBalance(userId, balance) {
      db.table('users')
        .update({ credits_balance: balance, updated_at: new Date().toISOString() })
        .eq('id', userId)
        .execute();
    },

    async consumeCreditsAtomic(userId, amount, entry) {
      // `deductCredits` runs one synchronous conditional UPDATE and the ledger
      // insert follows in the same tick, so no other consumer can observe or
      // spend the balance in between.
      const balance = db.deductCredits(userId, amount);
      if (balance === undefined) {
        return undefined;
      }
      db.table('credit_transactions')
        .insert({
          id: entry.id,
          user_id: userId,
          amount: -amount,
          balance_after: balance,
          reason: entry.reason,
          created_at: toIso(entry.createdAt) ?? new Date().toISOString(),
        })
        .execute();
      return balance;
    },

    async insertUser(record) {
      db.table('users')
        .insert({
          id: record.id,
          email: record.email,
          full_name: record.fullName,
          role: record.role,
          credits_balance: record.creditsBalance,
        })
        .execute();
    },

    async insertCreditTransaction(record) {
      db.table('credit_transactions')
        .insert({
          id: record.id,
          user_id: record.userId,
          amount: record.amount,
          balance_after: record.balanceAfter,
          reason: record.reason,
          created_at: toIso(record.createdAt) ?? new Date().toISOString(),
        })
        .execute();
    },

    async listCreditTransactions(userId, limit) {
      return db
        .table('credit_transactions')
        .select()
        .eq('user_id', userId)
        .order('created_at', true)
        .limit(limit)
        .execute()
        .data.map((row) => ({
          id: String(row.id),
          userId: String(row.user_id),
          amount: Number(row.amount),
          balanceAfter: Number(row.balance_after),
          reason: String(row.reason),
          createdAt: (row.created_at as string | null | undefined) ?? null,
        }));
    },

    async cancelSubscriptions(userId) {
      db.table('subscriptions')
        .update({ status: 'canceled', updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .execute();
    },

    async claimProcessedEvent(record) {
      // SQLite has one writer at a time, so an insert that conflicts with the
      // primary key is the same atomic fence as Postgres' ON CONFLICT DO NOTHING.
      try {
        db.table('processed_events')
          .insert({
            id: record.id,
            kind: record.kind,
            user_id: record.userId,
            expires_at: record.expiresAt.toISOString(),
          })
          .execute();
        return true;
      } catch (error) {
        if (isUniqueViolation(error)) {
          return false;
        }
        throw error;
      }
    },

    async createPaymentOrder(record) {
      const existingUser = db.table('users').select('id').eq('id', record.userId).limit(1).execute()
        .data[0];
      if (!existingUser) {
        try {
          db.table('users')
            .insert({
              id: record.userId,
              email: `${record.userId}@recruitai.local`,
              full_name: 'Recruiter',
              role: 'recruiter',
              credits_balance: 10,
            })
            .execute();
        } catch (error) {
          if (!isUniqueViolation(error)) {
            throw error;
          }
        }
      }

      try {
        db.table('payment_orders')
          .insert({
            id: record.id,
            user_id: record.userId,
            plan_id: record.planId,
            amount: record.amount,
            currency: record.currency,
            razorpay_order_id: record.razorpayOrderId,
            razorpay_payment_id: record.razorpayPaymentId,
            status: record.status,
            paid_at: toIso(record.paidAt),
            created_at: toIso(record.createdAt) ?? new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .execute();
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
      }
    },

    async getPaymentOrderByOrderId(razorpayOrderId) {
      const row = db
        .table('payment_orders')
        .select()
        .eq('razorpay_order_id', razorpayOrderId)
        .limit(1)
        .execute().data[0];
      if (!row) return undefined;
      return {
        id: String(row.id),
        userId: String(row.user_id),
        planId: String(row.plan_id),
        amount: Number(row.amount),
        currency: String(row.currency),
        razorpayOrderId: String(row.razorpay_order_id),
        razorpayPaymentId: (row.razorpay_payment_id as string | null | undefined) ?? null,
        status: String(row.status) as PaymentOrderStatus,
        paidAt: (row.paid_at as string | null | undefined) ?? null,
        createdAt: (row.created_at as string | null | undefined) ?? null,
      };
    },

    async getPaymentOrderByPaymentId(razorpayPaymentId) {
      const row = db
        .table('payment_orders')
        .select()
        .eq('razorpay_payment_id', razorpayPaymentId)
        .limit(1)
        .execute().data[0];
      if (!row) return undefined;
      return {
        id: String(row.id),
        userId: String(row.user_id),
        planId: String(row.plan_id),
        amount: Number(row.amount),
        currency: String(row.currency),
        razorpayOrderId: String(row.razorpay_order_id),
        razorpayPaymentId: (row.razorpay_payment_id as string | null | undefined) ?? null,
        status: String(row.status) as PaymentOrderStatus,
        paidAt: (row.paid_at as string | null | undefined) ?? null,
        createdAt: (row.created_at as string | null | undefined) ?? null,
      };
    },

    async releaseProcessedEvent(eventId) {
      db.table('processed_events').delete().eq('id', eventId).execute();
    },

    async updatePaymentOrderStatus(razorpayOrderId, status, razorpayPaymentId, paidAt) {
      if (status === 'failed') {
        const existing = db
          .table('payment_orders')
          .select('status')
          .eq('razorpay_order_id', razorpayOrderId)
          .limit(1)
          .execute().data[0];
        if (existing && (existing.status === 'paid' || existing.status === 'refunded')) {
          return;
        }
      }
      const patch: Record<string, unknown> = {
        status,
        updated_at: new Date().toISOString(),
      };
      if (razorpayPaymentId !== undefined) patch['razorpay_payment_id'] = razorpayPaymentId;
      if (paidAt !== undefined) patch['paid_at'] = toIso(paidAt);
      db.table('payment_orders').update(patch).eq('razorpay_order_id', razorpayOrderId).execute();
    },

    async activateSubscriptionAtomic(input) {
      const { subscription } = input;
      // SQLite executes synchronously on one writer connection.
      try {
        db.table('processed_events')
          .insert({
            id: input.eventId,
            kind: input.eventKind,
            user_id: subscription.userId,
            expires_at: input.expiresAt.toISOString(),
          })
          .execute();
      } catch (error) {
        if (isUniqueViolation(error)) {
          const existingBal = db
            .table('users')
            .select('credits_balance')
            .eq('id', subscription.userId)
            .limit(1)
            .execute().data[0]?.credits_balance;
          return { applied: false, creditsBalance: Number(existingBal ?? 10) };
        }
        throw error;
      }

      // Second replay fence at the order level (mirrors Postgres transaction guard).
      if (subscription.razorpayOrderId) {
        const orderRow = db
          .table('payment_orders')
          .select('user_id, status')
          .eq('razorpay_order_id', subscription.razorpayOrderId)
          .limit(1)
          .execute().data[0];
        if (orderRow) {
          if (String(orderRow.user_id) !== subscription.userId) {
            db.table('processed_events').delete().eq('id', input.eventId).execute();
            throw new Error('Order ownership mismatch.');
          }
          if (orderRow.status === 'paid' || orderRow.status === 'refunded') {
            const existingBal = db
              .table('users')
              .select('credits_balance')
              .eq('id', subscription.userId)
              .limit(1)
              .execute().data[0]?.credits_balance;
            return { applied: false, creditsBalance: Number(existingBal ?? 10) };
          }
        }
      }

      const existingUser = db
        .table('users')
        .select('id, credits_balance')
        .eq('id', subscription.userId)
        .limit(1)
        .execute().data[0];

      const currentBal =
        existingUser &&
        existingUser.credits_balance !== undefined &&
        existingUser.credits_balance !== null
          ? Number(existingUser.credits_balance)
          : 10;
      const newBalance = currentBal + input.creditsToAdd;

      if (existingUser) {
        db.table('users')
          .update({ credits_balance: newBalance, updated_at: input.nowIso })
          .eq('id', subscription.userId)
          .execute();
      } else {
        db.table('users')
          .insert({
            id: subscription.userId,
            email: `${subscription.userId}@recruitai.local`,
            full_name: 'Recruiter',
            role: 'recruiter',
            credits_balance: newBalance,
          })
          .execute();
      }

      const existingSub = db
        .table('subscriptions')
        .select('id')
        .eq('user_id', subscription.userId)
        .limit(1)
        .execute().data[0];
      const subValues = {
        plan_id: subscription.planId,
        status: subscription.status,
        razorpay_order_id: subscription.razorpayOrderId,
        razorpay_payment_id: subscription.razorpayPaymentId,
        razorpay_subscription_id: subscription.razorpaySubscriptionId ?? null,
        current_period_start: toIso(subscription.currentPeriodStart),
        current_period_end: toIso(subscription.currentPeriodEnd),
        updated_at: input.nowIso,
      };
      if (existingSub) {
        db.table('subscriptions').update(subValues).eq('id', String(existingSub.id)).execute();
      } else {
        db.table('subscriptions')
          .insert({
            id: subscription.id,
            user_id: subscription.userId,
            ...subValues,
            created_at: toIso(subscription.createdAt) ?? input.nowIso,
          })
          .execute();
      }

      db.table('credit_transactions')
        .insert({
          id: input.transactionId,
          user_id: subscription.userId,
          amount: input.creditsToAdd,
          balance_after: newBalance,
          reason: input.transactionReason,
          created_at: input.nowIso,
        })
        .execute();

      if (subscription.razorpayOrderId) {
        db.table('payment_orders')
          .update({
            status: 'paid',
            razorpay_payment_id: subscription.razorpayPaymentId,
            paid_at: input.nowIso,
            updated_at: input.nowIso,
          })
          .eq('razorpay_order_id', subscription.razorpayOrderId)
          .execute();
      }

      return { applied: true, creditsBalance: newBalance };
    },

    async processRefundAtomic(input) {
      try {
        db.table('processed_events')
          .insert({
            id: input.eventId,
            kind: 'webhook',
            user_id: input.userId,
            expires_at: input.expiresAt.toISOString(),
          })
          .execute();
      } catch (error) {
        if (isUniqueViolation(error)) {
          const bal = db
            .table('users')
            .select('credits_balance')
            .eq('id', input.userId)
            .limit(1)
            .execute().data[0]?.credits_balance;
          return { applied: false, deducted: 0, creditsBalance: Number(bal ?? 0) };
        }
        throw error;
      }

      const existingUser = db
        .table('users')
        .select('id, credits_balance')
        .eq('id', input.userId)
        .limit(1)
        .execute().data[0];
      const currentBal = Number(existingUser?.credits_balance ?? 0);
      const deducted = Math.max(0, Math.min(currentBal, input.creditsToDeduct));
      const newBalance = currentBal - deducted;

      if (existingUser) {
        db.table('users')
          .update({ credits_balance: newBalance, updated_at: input.nowIso })
          .eq('id', input.userId)
          .execute();
      }

      db.table('credit_transactions')
        .insert({
          id: input.transactionId,
          user_id: input.userId,
          amount: -deducted,
          balance_after: newBalance,
          reason: input.transactionReason,
          created_at: input.nowIso,
        })
        .execute();

      if (input.razorpayOrderId && input.isFullRefund !== false) {
        db.table('payment_orders')
          .update({ status: 'refunded', updated_at: input.nowIso })
          .eq('razorpay_order_id', input.razorpayOrderId)
          .execute();
      }

      if (input.isFullRefund && input.razorpayPaymentId) {
        const subRow = db
          .table('subscriptions')
          .select('id, razorpay_payment_id')
          .eq('user_id', input.userId)
          .limit(1)
          .execute().data[0];
        if (subRow && subRow.razorpay_payment_id === input.razorpayPaymentId) {
          db.table('subscriptions')
            .update({ status: 'refunded', updated_at: input.nowIso })
            .eq('id', String(subRow.id))
            .execute();
        }
      }

      return { applied: true, deducted, creditsBalance: newBalance };
    },
  };
}

export interface PaymentStoreOptions {
  readonly config?: AppConfig;
  /** Explicit Drizzle handle (tests / scripts). */
  readonly db?: Database;
  /** Explicit SQLite fallback handle (tests). */
  readonly fallback?: FallbackDatabase;
}

/**
 * Resolve the production store: PostgreSQL when `DATABASE_URL` is configured,
 * otherwise the local SQLite fallback, mirroring the Python database choice.
 * Lazy by design, so constructing a payment service never opens a connection.
 */
export function createPaymentStore(options: PaymentStoreOptions = {}): PaymentStore {
  if (options.db) {
    return createDrizzlePaymentStore(options.db);
  }
  if (options.fallback) {
    return createSqlitePaymentStore(options.fallback);
  }
  const config = options.config ?? getConfig();
  return config.database.url
    ? createDrizzlePaymentStore(getDb())
    : createSqlitePaymentStore(getFallbackDatabase());
}
