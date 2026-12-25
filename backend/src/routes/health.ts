import { Router, type Request, type RequestHandler, type Response } from 'express';

import type { AppConfig } from '../config/index.js';
import {
  createWorkspaceQueryStore,
  type WorkspaceQueryStore,
} from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { isDraining } from '../lifecycle.js';
import { probeRedisHealth } from '../redis/health.js';
import { recordDependencyProbe } from '../resilience/dependencies.js';
import { isSafeHttpUrl } from '../schemas/common.js';

/**
 * Public liveness and authenticated readiness probes, ported from
 * `app/main.py` (ENG-5).
 *
 * Liveness is intentionally shallow: load balancers get a 200 as long as the
 * process can answer, and anonymous callers never see database topology.
 *
 * Readiness is authenticated like Python's `Depends(get_current_user_id)` and
 * performs real dependency checks:
 *   1. database round trip (latency + backend type),
 *   2. LLM provider configuration (model list only; never the key),
 *   3. authentication mode.
 *
 * Failure semantics match Python: an unreachable database is `unhealthy` with
 * HTTP 503; a working SQLite fallback or unconfigured LLM is `degraded` with
 * HTTP 200. Error details are reduced to the exception type, so raw database
 * errors, credentials and stack traces never reach the caller.
 */

export const SERVER_START_TIME = Date.now();
export const API_VERSION = '2.0.0';

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function liveness(_req: Request, res: Response): void {
  const draining = isDraining();
  res.status(draining ? 503 : 200).json({
    status: draining ? 'unhealthy' : 'healthy',
    message: 'RecruitAI backend API server is operational.',
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.round((Date.now() - SERVER_START_TIME) / 10) / 100,
    version: API_VERSION,
    services: {
      backend: draining ? 'unhealthy' : 'healthy',
      database: 'monitored',
      redis: 'monitored',
      llm: 'monitored',
      auth: 'monitored',
      supabase: 'monitored',
      tavily: 'monitored',
      smtp: 'monitored',
      razorpay: 'monitored',
      frontend: 'monitored',
      workers: 'monitored',
    },
  });
}

/** Public liveness probes — mirror GET / and GET /health | /api/health. */
export const healthRouter = Router();

healthRouter.get('/', (_req: Request, res: Response) => {
  res.json({ message: 'RecruitAI backend API server is running successfully.' });
});

// Registered separately so `req.route.path` stays a string and the request
// metrics middleware can label these endpoints instead of `unmatched`.
healthRouter.get('/health', liveness);
healthRouter.get('/api/health', liveness);

export interface ReadinessRouterOptions {
  readonly config: AppConfig;
  /** Shared Phase 15 store; defaults to the configured Drizzle/SQLite store. */
  readonly queryStore?: WorkspaceQueryStore;
  /** Injectable auth middleware (tests); defaults to `requireAuth({ config })`. */
  readonly auth?: RequestHandler;
  /** Optional frontend base URL to probe (defaults to `process.env.FRONTEND_URL`). */
  readonly frontendUrl?: string;
  /** Injectable fetch implementation for frontend health probe tests. */
  readonly fetchImpl?: typeof fetch;
}

interface BackendService {
  status: 'healthy' | 'unhealthy';
  role: string;
  draining: boolean;
  version: string;
  uptime_seconds: number;
}

interface DatabaseService {
  status: 'healthy' | 'unhealthy';
  type?: string;
  latency_ms: number;
  error_type?: string;
}

interface RedisService {
  status: 'healthy' | 'degraded' | 'unhealthy' | 'not_configured';
  configured: boolean;
  mode: 'distributed' | 'in_memory' | 'in_memory_fallback' | 'unavailable';
  latency_ms?: number;
  error_type?: string;
}

interface LlmService {
  status: 'configured' | 'unconfigured' | 'error';
  provider?: string;
  models?: readonly string[];
  kill_switch?: boolean;
  warning?: string;
  error_type?: string;
}

interface AuthService {
  mode: 'local_dev' | 'supabase_jwt' | 'unconfigured_jwt';
  local_auth_enabled: boolean;
}

interface SupabaseService {
  status: 'configured' | 'unconfigured';
  auth_configured: boolean;
  storage_configured: boolean;
}

interface IntegrationService {
  status: 'configured' | 'unconfigured';
}

interface SmtpService {
  status: 'configured' | 'unconfigured';
  mode: 'smtp' | 'simulated';
}

interface RazorpayService {
  status: 'configured' | 'mock_mode';
  webhook_configured: boolean;
}

interface WorkersService {
  status: 'enabled' | 'inline';
  enabled: boolean;
}

interface FrontendService {
  status: 'healthy' | 'unhealthy' | 'not_configured';
  latency_ms?: number;
  status_code?: number;
  error_type?: string;
}

const FRONTEND_PROBE_TIMEOUT_MS = 2000;

async function probeFrontendHealth(
  rawUrl: string | undefined,
  fetchImpl: typeof fetch,
): Promise<FrontendService> {
  const trimmed = rawUrl?.trim();
  if (!trimmed || !isSafeHttpUrl(trimmed)) {
    return { status: 'not_configured' };
  }
  const base = trimmed.replace(/\/+$/, '');
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FRONTEND_PROBE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${base}/api/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    return {
      status: response.ok ? 'healthy' : 'unhealthy',
      status_code: response.status,
      latency_ms: roundMs(performance.now() - started),
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      latency_ms: roundMs(performance.now() - started),
      error_type: errorType(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Same placeholder guard as Python's `"your_gemini" not in key`. */
function isLlmConfigured(config: AppConfig): boolean {
  const key = config.llm.geminiApiKey;
  return Boolean(key) && !key?.includes('your_gemini');
}

/** Python's auth readiness modes, without exposing secrets or key lengths. */
export function resolveAuthMode(config: AppConfig): AuthService {
  const useLocalAuth = config.auth.useLocalAuth;
  return {
    mode: useLocalAuth ? 'local_dev' : config.auth.jwtSecret ? 'supabase_jwt' : 'unconfigured_jwt',
    local_auth_enabled: useLocalAuth,
  };
}

export function createReadinessRouter(options: ReadinessRouterOptions): Router {
  const router = Router();
  const auth = options.auth ?? requireAuth({ config: options.config });
  let store = options.queryStore;

  const getStore = (): WorkspaceQueryStore => {
    store ??= createWorkspaceQueryStore({ config: options.config });
    return store;
  };

  const readiness: RequestHandler = async (_req, res) => {
    const draining = isDraining();
    let overallHealthy = !draining;
    let degraded = false;
    const uptimeSeconds = roundMs((Date.now() - SERVER_START_TIME) / 1000);

    const services: {
      backend: BackendService;
      database: DatabaseService;
      redis: RedisService;
      llm: LlmService;
      auth: AuthService;
      supabase: SupabaseService;
      tavily: IntegrationService;
      smtp: SmtpService;
      razorpay: RazorpayService;
      workers: WorkersService;
      frontend: FrontendService;
    } = {
      backend: {
        status: draining ? 'unhealthy' : 'healthy',
        role: options.config.serviceRole,
        draining,
        version: API_VERSION,
        uptime_seconds: uptimeSeconds,
      },
      database: { status: 'healthy', latency_ms: 0 },
      redis: { status: 'not_configured', configured: false, mode: 'in_memory' },
      llm: { status: 'unconfigured' },
      auth: { mode: 'unconfigured_jwt', local_auth_enabled: false },
      supabase: {
        status:
          options.config.supabase.url && options.config.supabase.serviceRoleKey
            ? 'configured'
            : 'unconfigured',
        auth_configured: Boolean(options.config.supabase.url && options.config.supabase.anonKey),
        storage_configured: Boolean(
          options.config.supabase.url && options.config.supabase.serviceRoleKey,
        ),
      },
      tavily: {
        status:
          options.config.llm.tavilyApiKey &&
          !options.config.llm.tavilyApiKey.includes('your_tavily')
            ? 'configured'
            : 'unconfigured',
      },
      smtp: {
        status:
          options.config.smtp.server && options.config.smtp.username && options.config.smtp.password
            ? 'configured'
            : 'unconfigured',
        mode:
          options.config.smtp.server && options.config.smtp.username && options.config.smtp.password
            ? 'smtp'
            : 'simulated',
      },
      razorpay: {
        status:
          options.config.razorpay.keyId && options.config.razorpay.keySecret
            ? 'configured'
            : 'mock_mode',
        webhook_configured: Boolean(options.config.razorpay.webhookSecret),
      },
      workers: {
        status: options.config.workers.enabled ? 'enabled' : 'inline',
        enabled: options.config.workers.enabled,
      },
      frontend: { status: 'not_configured' },
    };

    const frontendUrl = options.frontendUrl ?? process.env['FRONTEND_URL'];
    const fetchImpl = options.fetchImpl ?? fetch;
    const frontendProbePromise = probeFrontendHealth(frontendUrl, fetchImpl);

    // 1. Database connectivity.
    const dbStarted = performance.now();
    try {
      const database = getStore();
      await database.ping();
      services.database = {
        status: 'healthy',
        // Python reports `supabase_postgresql` for the hosted database. Keep
        // that label while the internal store kind stays deployment-neutral.
        type: database.kind === 'sqlite_fallback' ? 'sqlite_fallback' : 'supabase_postgresql',
        latency_ms: roundMs(performance.now() - dbStarted),
      };
      // A working SQLite fallback is usable but operationally degraded, as in
      // the Python readiness probe.
      if (database.kind === 'sqlite_fallback') {
        degraded = true;
      }
      // Phase 24: readiness is the canonical Postgres probe, so it keeps the
      // shared breaker in sync with observed database health.
      await recordDependencyProbe('postgres', options.config, true);
    } catch (error) {
      overallHealthy = false;
      services.database = {
        status: 'unhealthy',
        error_type: errorType(error),
        latency_ms: roundMs(performance.now() - dbStarted),
      };
      await recordDependencyProbe('postgres', options.config, false, error);
    }

    // 2. Fleet state (Redis). By default a failed ping makes the whole probe
    // unhealthy so traffic drains away; with REDIS_DEGRADED_MODE_ENABLED the
    // replica keeps serving from in-memory state and reports `degraded` instead.
    if (options.config.jobs.redisUrl) {
      const redisStarted = performance.now();
      const redisHealth = await probeRedisHealth(options.config);
      const redisLatency = roundMs(performance.now() - redisStarted);
      if (redisHealth.healthy) {
        services.redis = {
          status: 'healthy',
          configured: true,
          mode: 'distributed',
          latency_ms: redisLatency,
        };
      } else if (options.config.resilience.redisDegradedModeEnabled) {
        degraded = true;
        services.redis = {
          status: 'degraded',
          configured: true,
          mode: 'in_memory_fallback',
          latency_ms: redisLatency,
          error_type: errorType(redisHealth.error),
        };
      } else {
        overallHealthy = false;
        services.redis = {
          status: 'unhealthy',
          configured: true,
          mode: 'unavailable',
          latency_ms: redisLatency,
          error_type: errorType(redisHealth.error),
        };
      }
    }

    // 3. LLM provider configuration. The key itself is never returned.
    if (isLlmConfigured(options.config)) {
      services.llm = {
        status: 'configured',
        provider: 'google_gemini',
        models: options.config.llm.rotatingModels,
        ...(options.config.llm.killSwitch ? { kill_switch: true } : {}),
      };
    } else {
      degraded = true;
      services.llm = {
        status: 'unconfigured',
        warning: 'GEMINI_API_KEY is missing or unconfigured',
      };
    }

    // 4. Authentication mode.
    services.auth = resolveAuthMode(options.config);

    // 5. Frontend probe (non-fatal to backend readiness to avoid circular outages).
    services.frontend = await frontendProbePromise;

    const status = overallHealthy ? (degraded ? 'degraded' : 'healthy') : 'unhealthy';
    res.status(overallHealthy ? 200 : 503).json({
      status,
      message: 'RecruitAI readiness diagnostics completed.',
      timestamp: new Date().toISOString(),
      uptime_seconds: uptimeSeconds,
      version: API_VERSION,
      services,
    });
  };

  // Registered separately so metrics can label each endpoint; both require auth.
  router.get('/health/ready', auth, readiness);
  router.get('/api/health/ready', auth, readiness);

  return router;
}
