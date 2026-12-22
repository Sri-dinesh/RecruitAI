import { Router, type RequestHandler } from 'express';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import type { WorkspaceQueryStore } from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  rubricPreviewRequestSchema,
  rubricUpdateRequestSchema,
  type RubricPreviewRequest,
  type RubricUpdateRequest,
} from '../schemas/rubric.js';
import { createRubricService, type RubricService } from '../services/rubric-service.js';

import { routeParam } from './params.js';

export interface RubricRouterOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly rubricService?: RubricService;
  readonly auth?: RequestHandler;
}

function resolveRubricService(options: RubricRouterOptions): RubricService {
  return (
    options.rubricService ??
    createRubricService({
      ...(options.config === undefined ? {} : { config: options.config }),
      ...(options.queryStore === undefined ? {} : { queryStore: options.queryStore }),
    })
  );
}

/**
 * Mounted under `/api/sessions`.
 *
 * - GET  /:session_id/rubric
 * - POST /:session_id/rubric/preview
 * - PUT  /:session_id/rubric
 * - POST /:session_id/rubric/reset
 */
export function createRubricRouter(options: RubricRouterOptions = {}): Router {
  const router = Router();
  const service = resolveRubricService(options);
  const auth =
    options.auth ?? (options.config ? requireAuth({ config: options.config }) : requireAuth());

  router.get('/:session_id/rubric', auth, async (req, res) => {
    res.json(await service.getRubric(getCurrentUserId(), routeParam(req.params['session_id'])));
  });

  router.post(
    '/:session_id/rubric/preview',
    auth,
    validateBody(rubricPreviewRequestSchema),
    async (req, res) => {
      const body = req.body as RubricPreviewRequest;
      res.json(
        await service.previewRubric(
          getCurrentUserId(),
          routeParam(req.params['session_id']),
          body.weights,
          body.knockout_rules,
        ),
      );
    },
  );

  router.put(
    '/:session_id/rubric',
    auth,
    validateBody(rubricUpdateRequestSchema),
    async (req, res) => {
      const body = req.body as RubricUpdateRequest;
      res.json(
        await service.applyRubric(
          getCurrentUserId(),
          routeParam(req.params['session_id']),
          body.weights,
          body.knockout_rules,
          body.note,
        ),
      );
    },
  );

  router.post('/:session_id/rubric/reset', auth, async (req, res) => {
    res.json(await service.resetRubric(getCurrentUserId(), routeParam(req.params['session_id'])));
  });

  return router;
}
