import { Router, type RequestHandler } from 'express';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import type { WorkspaceQueryStore } from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { createRateLimitMiddleware } from '../middleware/rate-limit.js';
import { validateBody } from '../middleware/validate.js';
import type { RedisStore } from '../redis/client.js';
import {
  createReviewLinkSchema,
  submitHmFeedbackSchema,
  type CreateReviewLinkInput,
  type SubmitHmFeedbackInput,
} from '../schemas/review.js';
import { createReviewService, type ReviewService } from '../services/review-service.js';
import { queryToken, routeParam } from './params.js';

export interface ReviewRouterOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly reviewService?: ReviewService;
  readonly rateLimitStore?: RedisStore | null;
  readonly feedbackMaxPerWindow?: number;
  readonly feedbackWindowMs?: number;
  readonly auth?: RequestHandler;
}

function resolveService(options: ReviewRouterOptions): ReviewService {
  return (
    options.reviewService ??
    createReviewService({
      ...(options.config === undefined ? {} : { config: options.config }),
      ...(options.queryStore === undefined ? {} : { queryStore: options.queryStore }),
    })
  );
}

/**
 * Authenticated recruiter routes mounted under `/api/sessions`.
 *
 * - GET    /:session_id/review-links
 * - POST   /:session_id/review-links
 * - DELETE /:session_id/review-links/:link_id
 */
export function createReviewManagementRouter(options: ReviewRouterOptions = {}): Router {
  const router = Router();
  const service = resolveService(options);
  const auth =
    options.auth ?? (options.config ? requireAuth({ config: options.config }) : requireAuth());

  router.get('/:session_id/review-links', auth, async (req, res) => {
    res.json(
      await service.listReviewLinks(getCurrentUserId(), routeParam(req.params['session_id'])),
    );
  });

  router.post(
    '/:session_id/review-links',
    auth,
    validateBody(createReviewLinkSchema),
    async (req, res) => {
      const created = await service.createReviewLink(
        getCurrentUserId(),
        routeParam(req.params['session_id']),
        req.body as CreateReviewLinkInput,
      );
      res.status(201).json(created);
    },
  );

  router.delete('/:session_id/review-links/:link_id', auth, async (req, res) => {
    res.json(
      await service.revokeReviewLink(
        getCurrentUserId(),
        routeParam(req.params['session_id']),
        routeParam(req.params['link_id']),
      ),
    );
  });

  return router;
}

/**
 * Public unauthenticated Hiring Manager Review routes mounted under `/api/public`.
 *
 * - GET  /review/:job_id?k=<token>
 * - POST /review/:job_id/feedback
 */
export function createPublicReviewRouter(options: ReviewRouterOptions = {}): Router {
  const router = Router();
  const service = resolveService(options);

  const feedbackLimiter = createRateLimitMiddleware({
    enabled: true,
    windowMs: options.feedbackWindowMs ?? 15 * 60 * 1000,
    maxRequests: options.feedbackMaxPerWindow ?? 20,
    key: (req) => `hm_feedback:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`,
    store: options.rateLimitStore ?? null,
  });

  router.get('/review/:job_id', async (req, res) => {
    res.json(
      await service.getPublicReview(routeParam(req.params['job_id']), queryToken(req.query['k'])),
    );
  });

  router.post(
    '/review/:job_id/feedback',
    feedbackLimiter,
    validateBody(submitHmFeedbackSchema),
    async (req, res) => {
      res.json(
        await service.submitFeedback(
          routeParam(req.params['job_id']),
          req.body as SubmitHmFeedbackInput,
        ),
      );
    },
  );

  return router;
}
