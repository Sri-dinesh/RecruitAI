import { getConfig, type AppConfig } from './config/index.js';
import { loadEnvFileIfPresent } from './config/env.js';
import { evaluatePreflight } from './config/preflight.js';
import { createChatJobManager } from './jobs/index.js';
import { createRetentionScheduler } from './jobs/retention-scheduler.js';
import { closeSharedRedisStore } from './redis/client.js';
import {
  createCampaignService,
  type ExecuteAgentTurnInput,
} from './services/campaign-service.js';
import { startEventLoopMonitor } from './telemetry/event-loop.js';
import { createLogger, setDefaultLogLevel } from './telemetry/logger.js';
import { closeWorkerPool } from './workers/pool.js';

const logger = createLogger('recruitai.worker');

/**
 * Dedicated RecruitAI background worker entrypoint.
 *
 * Consumes BullMQ agent jobs and runs scheduled retention sweeps outside the
 * HTTP API process so long-running LLM/CPU workloads cannot contend with live
 * request latency.
 */
function loadWorkerConfigOrExit(): AppConfig {
  try {
    loadEnvFileIfPresent();
    const loaded = getConfig();
    if (!loaded.jobs.redisUrl) {
      throw new Error('REDIS_URL is required to run the dedicated worker.');
    }
    return loaded.serviceRole === 'worker'
      ? loaded
      : { ...loaded, serviceRole: 'worker' };
  } catch (error) {
    logger.error('[recruitai-worker] invalid configuration', {
      error_type: error instanceof Error ? error.constructor.name : typeof error,
      detail: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
}

const config = loadWorkerConfigOrExit();
setDefaultLogLevel(config.logging.level);

if (config.isProduction) {
  const report = evaluatePreflight(config, process.env);
  for (const check of report.checks) {
    if (check.status === 'warn') {
      logger.warn(`[recruitai-worker] preflight warning ${check.id}: ${check.detail}`);
    }
  }
  if (!report.ok) {
    for (const check of report.checks) {
      if (check.status === 'fail') {
        logger.error(`[recruitai-worker] preflight failure ${check.id}: ${check.detail}`);
      }
    }
    logger.error('[recruitai-worker] production preflight failed; refusing to start');
    process.exit(1);
  }
}

const campaignService = createCampaignService({ config });
const jobManager = createChatJobManager({
  config,
  mode: 'consumer',
  runner: (payload) =>
    campaignService.executeAgentTurn(payload as unknown as ExecuteAgentTurnInput),
});

const retentionScheduler = createRetentionScheduler({ config });
retentionScheduler.start();

const eventLoopMonitor = startEventLoopMonitor({
  warnMs: config.telemetry.eventLoopLagWarnMs,
});

logger.info(
  `[recruitai-worker] worker started (${config.environment}, queue=${config.jobs.queueName}, concurrency=${config.jobs.workerConcurrency})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info(`[recruitai-worker] ${signal} received; draining active jobs before exit.`);

  retentionScheduler.stop();
  eventLoopMonitor.stop();

  if (jobManager.shutdown) {
    try {
      await jobManager.shutdown({ force: true });
    } catch (error) {
      logger.warn(
        `[recruitai-worker] job manager shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  await closeWorkerPool();
  await closeSharedRedisStore();

  logger.info('[recruitai-worker] shutdown complete.');
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
