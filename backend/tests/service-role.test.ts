import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { loadConfig } from '../src/config/index.js';
import { evaluatePreflight } from '../src/config/preflight.js';
import { createChatJobManager } from '../src/jobs/index.js';
import {
  RedisChatJobManager,
  type RedisCommandClient,
  type RedisJobBackend,
  type RedisJobManagerMode,
} from '../src/jobs/redis-job-manager.js';

function baseProdEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ENVIRONMENT: 'production',
    NODE_ENV: 'production',
    LLM_DATA_USE_MODE: 'zero_retention_verified',
    GEMINI_API_KEY: 'test-gemini-key-1234567890',
    TAVILY_API_KEY: 'test-tavily-key-1234567890',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-1234567890',
    SUPABASE_JWT_SECRET: '0123456789abcdef0123456789abcdef',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/postgres',
    ALLOWED_ORIGINS: 'https://app.example.com',
    USE_LOCAL_AUTH: 'false',
    ...overrides,
  };
}

function makeMinimalRedisClient(): RedisCommandClient {
  const hashes = new Map<string, Record<string, string>>();
  return {
    async hset(key, values) {
      hashes.set(key, { ...(hashes.get(key) ?? {}), ...values });
      return 1;
    },
    async hgetall(key) {
      return hashes.get(key) ?? {};
    },
    async expire() {
      return 1;
    },
    async del(key) {
      hashes.delete(key);
      return 1;
    },
    async lrange() {
      return [];
    },
    async rpush() {
      return 1;
    },
    async ltrim() {
      return 'OK';
    },
    async incr() {
      return 1;
    },
    async decr() {
      return 0;
    },
    async publish() {
      return 0;
    },
    async subscribe() {
      return 1;
    },
    async unsubscribe() {
      return 1;
    },
    on() {},
    off() {},
    async eval() {
      return 1;
    },
    async quit() {
      return 'OK';
    },
  };
}

describe('SERVICE_ROLE config and preflight', () => {
  it('defaults serviceRole to all and rejects invalid values', () => {
    const config = loadConfig({});
    assert.equal(config.serviceRole, 'all');

    assert.throws(() => loadConfig({ SERVICE_ROLE: 'invalid' }), /Invalid SERVICE_ROLE/);
  });

  it('requires REDIS_URL when SERVICE_ROLE=worker', () => {
    assert.throws(
      () => loadConfig({ SERVICE_ROLE: 'worker' }),
      /SERVICE_ROLE=worker requires REDIS_URL/,
    );

    const workerConfig = loadConfig({
      SERVICE_ROLE: 'worker',
      REDIS_URL: 'redis://localhost:6379',
    });
    assert.equal(workerConfig.serviceRole, 'worker');
  });

  it('fails production preflight for SERVICE_ROLE=api without REDIS_URL and passes with it', () => {
    const missingRedisEnv = baseProdEnv({ SERVICE_ROLE: 'api' });
    const missingReport = evaluatePreflight(loadConfig(missingRedisEnv), missingRedisEnv);
    const missingCheck = missingReport.checks.find((c) => c.id === 'redis');
    assert.equal(missingCheck?.status, 'fail');
    assert.equal(missingReport.ok, false);

    const withRedisEnv = baseProdEnv({
      SERVICE_ROLE: 'api',
      REDIS_URL: 'redis://localhost:6379',
    });
    const okReport = evaluatePreflight(loadConfig(withRedisEnv), withRedisEnv);
    const okCheck = okReport.checks.find((c) => c.id === 'redis');
    assert.equal(okCheck?.status, 'pass');
  });
});

describe('API vs Worker RedisChatJobManager modes', () => {
  it('passes producer/consumer mode from serviceRole in createChatJobManager', async () => {
    const seenModes: Array<RedisJobManagerMode | undefined> = [];
    const factory = (opts: { mode?: RedisJobManagerMode }): RedisJobBackend => {
      seenModes.push(opts.mode);
      return {
        redis: makeMinimalRedisClient(),
        subscriber: opts.mode === 'consumer' ? null : makeMinimalRedisClient(),
        queue:
          opts.mode === 'consumer'
            ? null
            : { add: async () => ({}), close: async () => {} },
        worker:
          opts.mode === 'producer'
            ? null
            : { onError: () => {}, pause: async () => {}, close: async () => {} },
      };
    };

    const apiMgr = createChatJobManager({
      config: loadConfig({ SERVICE_ROLE: 'api', REDIS_URL: 'redis://localhost:6379' }),
      runner: async () => ({}),
      backendFactory: factory,
    });
    const workerMgr = createChatJobManager({
      config: loadConfig({ SERVICE_ROLE: 'worker', REDIS_URL: 'redis://localhost:6379' }),
      runner: async () => ({}),
      backendFactory: factory,
    });

    assert.deepEqual(seenModes, ['producer', 'consumer']);
    await apiMgr.shutdown?.();
    await workerMgr.shutdown?.({ force: true });
  });

  it('rejects enqueue and streamEvents in consumer-only mode and shuts down cleanly', async () => {
    const manager = new RedisChatJobManager({
      redisUrl: 'redis://localhost:6379',
      mode: 'consumer',
      runner: async () => ({}),
      backendFactory: () => ({
        redis: makeMinimalRedisClient(),
        subscriber: null,
        queue: null,
        worker: { onError: () => {}, pause: async () => {}, close: async () => {} },
      }),
    });

    const job = await manager.createJob('user-1', 'sess-1');

    await assert.rejects(
      () => manager.startJob(job.job_id, { session_id: 'sess-1', user_id: 'user-1', message: 'hi' }),
      /consumer-only mode/,
    );

    const stream = manager.streamEvents(job.job_id, 'user-1');
    await stream.next(); // init frame
    await assert.rejects(() => stream.next(), /consumer-only mode/);

    await manager.shutdown({ force: true });
  });
});
