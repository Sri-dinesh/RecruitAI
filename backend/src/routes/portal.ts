import multer, { MulterError } from 'multer';
import { Router, type RequestHandler } from 'express';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import type { WorkspaceQueryStore } from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimitMiddleware } from '../middleware/rate-limit.js';
import { validateBody, validateForm } from '../middleware/validate.js';
import type { RedisStore } from '../redis/client.js';
import type { UploadedResumeFile } from '../schemas/ingest.js';
import {
  MAX_PUBLIC_RESUME_SIZE_BYTES,
  portalConfigUpdateSchema,
  publicApplicationFormSchema,
  type PortalConfigUpdate,
  type PublicApplicationForm,
} from '../schemas/portal.js';
import type { IngestionService } from '../services/ingestion-service.js';
import type { PaymentService } from '../services/payment-service.js';
import { createPortalService, type PortalService } from '../services/portal-service.js';
import { HttpError } from '../types/errors.js';

export interface PortalRouterOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly ingestionService?: IngestionService;
  readonly paymentService?: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'>;
  readonly portalService?: PortalService;
  readonly rateLimitStore?: RedisStore | null;
  readonly publicApplyMaxPerWindow?: number;
  readonly publicApplyWindowMs?: number;
  readonly auth?: RequestHandler;
}

type BoundedFileInfo = Partial<Express.Multer.File> & { sizeExceeded?: boolean };

const boundedPublicStorage: multer.StorageEngine = {
  _handleFile(_req, file, callback): void {
    if (!file.stream) {
      callback(new Error('Upload stream is unavailable.'));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let sizeExceeded = false;

    file.stream.on('data', (raw: Buffer | string) => {
      if (sizeExceeded) {
        return;
      }
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      const remaining = MAX_PUBLIC_RESUME_SIZE_BYTES - size;
      if (chunk.length > remaining) {
        sizeExceeded = true;
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });

    file.stream.on('error', (error: Error) => callback(error));
    file.stream.on('end', () => {
      const info: BoundedFileInfo = {
        buffer: sizeExceeded ? Buffer.alloc(0) : Buffer.concat(chunks),
        size,
        sizeExceeded,
      };
      callback(null, info);
    });
  },
  _removeFile(_req, _file, callback): void {
    callback(null);
  },
};

const singleResumeParser = multer({
  storage: boundedPublicStorage,
  limits: {
    files: 1,
    fields: 16,
    fieldNameSize: 100,
    fieldSize: 32 * 1024,
    parts: 20,
  },
}).single('resume');

const publicResumeUpload: RequestHandler = (req, res, next) => {
  singleResumeParser(req, res, (error: unknown) => {
    if (error === undefined || error === null) {
      next();
      return;
    }
    if (error instanceof MulterError) {
      if (error.code === 'LIMIT_FILE_COUNT') {
        next(new HttpError(400, 'Please upload a single resume file.'));
        return;
      }
      if (error.code === 'LIMIT_FILE_SIZE') {
        next(new HttpError(413, 'Resume file exceeds the maximum allowed size of 10 MB.'));
        return;
      }
      next(new HttpError(400, `Invalid upload: ${error.message}`));
      return;
    }
    next(error);
  });
};

function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function queryToken(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return undefined;
}

function resolveService(options: PortalRouterOptions): PortalService {
  return (
    options.portalService ??
    createPortalService({
      ...(options.config === undefined ? {} : { config: options.config }),
      ...(options.queryStore === undefined ? {} : { queryStore: options.queryStore }),
      ...(options.ingestionService === undefined ? {} : { ingestionService: options.ingestionService }),
      ...(options.paymentService === undefined ? {} : { paymentService: options.paymentService }),
    })
  );
}

/**
 * Authenticated recruiter management routes mounted under `/api/sessions`.
 *
 * - GET  /:session_id/portal
 * - PUT  /:session_id/portal
 * - POST /:session_id/portal/rotate-token
 */
export function createPortalManagementRouter(options: PortalRouterOptions = {}): Router {
  const router = Router();
  const service = resolveService(options);
  const auth =
    options.auth ?? (options.config ? requireAuth({ config: options.config }) : requireAuth());

  router.get('/:session_id/portal', auth, async (req, res) => {
    res.json(await service.getPortalConfig(getCurrentUserId(), param(req.params['session_id'])));
  });

  router.put(
    '/:session_id/portal',
    auth,
    validateBody(portalConfigUpdateSchema),
    async (req, res) => {
      res.json(
        await service.updatePortalConfig(
          getCurrentUserId(),
          param(req.params['session_id']),
          req.body as PortalConfigUpdate,
        ),
      );
    },
  );

  router.post('/:session_id/portal/rotate-token', auth, async (req, res) => {
    res.json(await service.rotatePortalToken(getCurrentUserId(), param(req.params['session_id'])));
  });

  return router;
}

/**
 * Public unauthenticated application portal routes mounted at `/api/public`.
 *
 * - GET  /jobs/:job_id?k=<token>
 * - POST /jobs/:job_id/apply
 */
export function createPublicPortalRouter(options: PortalRouterOptions = {}): Router {
  const router = Router();
  const service = resolveService(options);

  const applyRateLimit = createRateLimitMiddleware({
    enabled: true,
    windowMs: options.publicApplyWindowMs ?? 15 * 60 * 1000,
    maxRequests: options.publicApplyMaxPerWindow ?? 5,
    key: (req) => `portal_apply:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`,
    store: options.rateLimitStore ?? null,
  });

  router.get('/jobs/:job_id', async (req, res) => {
    res.json(await service.getPublicJob(param(req.params['job_id']), queryToken(req.query['k'])));
  });

  router.post(
    '/jobs/:job_id/apply',
    applyRateLimit,
    publicResumeUpload,
    validateForm(publicApplicationFormSchema),
    async (req, res) => {
      const form = req.body as PublicApplicationForm;
      const uploaded = req.file as UploadedResumeFile | undefined;
      const result = await service.submitPublicApplication(
        param(req.params['job_id']),
        form,
        queryToken(req.query['k']),
        uploaded,
      );
      res.status(201).json(result);
    },
  );

  return router;
}
