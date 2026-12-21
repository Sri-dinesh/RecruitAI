import { Router, type RequestHandler } from 'express';

import type { AppConfig } from '../config/index.js';
import { getCurrentUserId } from '../context/request-context.js';
import type { WorkspaceQueryStore } from '../db/workspace-query-store.js';
import { requireAuth } from '../middleware/auth.js';
import { getValidatedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import {
  createInterviewSchema,
  generatePrepKitSchema,
  interviewScorecardInputSchema,
  listInterviewsQuerySchema,
  sendInterviewInviteSchema,
  updateInterviewSchema,
  type CreateInterviewRequest,
  type GeneratePrepKitRequest,
  type InterviewScorecardInput,
  type ListInterviewsQuery,
  type SendInterviewInviteRequest,
  type UpdateInterviewRequest,
} from '../schemas/interviews.js';
import type { EmailService } from '../services/email-service.js';
import type { EvaluationService } from '../services/evaluation-service.js';
import type { PaymentService } from '../services/payment-service.js';
import { createInterviewService, type InterviewService } from '../services/interview-service.js';

export interface InterviewsRouterOptions {
  readonly config?: AppConfig;
  readonly queryStore?: WorkspaceQueryStore;
  readonly interviewService?: InterviewService;
  readonly emailService?: EmailService;
  readonly evaluationService?: EvaluationService;
  readonly paymentService?: Pick<PaymentService, 'getUserCredits' | 'consumeCredits'>;
  readonly auth?: RequestHandler;
}

function param(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

export function createInterviewsRouter(options: InterviewsRouterOptions = {}): Router {
  const router = Router();
  const service =
    options.interviewService ??
    createInterviewService({
      ...(options.config === undefined ? {} : { config: options.config }),
      ...(options.queryStore === undefined ? {} : { queryStore: options.queryStore }),
      ...(options.emailService === undefined ? {} : { emailService: options.emailService }),
      ...(options.evaluationService === undefined
        ? {}
        : { evaluationService: options.evaluationService }),
      ...(options.paymentService === undefined
        ? {}
        : { paymentService: options.paymentService }),
    });
  const auth =
    options.auth ?? (options.config ? requireAuth({ config: options.config }) : requireAuth());

  router.get('/', auth, validateQuery(listInterviewsQuerySchema), async (req, res) => {
    const query = getValidatedQuery<ListInterviewsQuery>(req);
    const items = await service.listInterviews(getCurrentUserId(), query);
    res.json({ interviews: items });
  });

  router.post('/', auth, validateBody(createInterviewSchema), async (req, res) => {
    const created = await service.createInterview(
      req.body as CreateInterviewRequest,
      getCurrentUserId(),
    );
    res.status(201).json(created);
  });

  router.post('/prep-kit', auth, validateBody(generatePrepKitSchema), async (req, res) => {
    const result = await service.generateStandalonePrepKit(
      req.body as GeneratePrepKitRequest,
      getCurrentUserId(),
    );
    res.json({ status: 'success', ...result });
  });

  router.patch('/:interview_id', auth, validateBody(updateInterviewSchema), async (req, res) => {
    const updated = await service.updateInterview(
      param(req.params['interview_id']),
      req.body as UpdateInterviewRequest,
      getCurrentUserId(),
    );
    res.json(updated);
  });

  router.get('/:interview_id/ics', auth, async (req, res) => {
    const includePrep = req.query['include_prep'] === 'true';
    const { filename, ics } = await service.buildIcsForInterview(
      param(req.params['interview_id']),
      getCurrentUserId(),
      includePrep,
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.type('text/calendar; charset=utf-8').send(ics);
  });

  router.post('/:interview_id/prep-kit', auth, async (req, res) => {
    const result = await service.generatePrepKitForInterview(
      param(req.params['interview_id']),
      getCurrentUserId(),
    );
    res.json(result);
  });

  router.get('/:interview_id/scorecards', auth, async (req, res) => {
    res.json(await service.getScorecards(param(req.params['interview_id']), getCurrentUserId()));
  });

  router.post(
    '/:interview_id/scorecards',
    auth,
    validateBody(interviewScorecardInputSchema),
    async (req, res) => {
      res.json(
        await service.saveScorecard(
          param(req.params['interview_id']),
          req.body as InterviewScorecardInput,
          getCurrentUserId(),
        ),
      );
    },
  );

  router.delete('/:interview_id/scorecards/:scorecard_id', auth, async (req, res) => {
    res.json(
      await service.deleteScorecard(
        param(req.params['interview_id']),
        param(req.params['scorecard_id']),
        getCurrentUserId(),
      ),
    );
  });

  router.post(
    '/:interview_id/send-invite',
    auth,
    validateBody(sendInterviewInviteSchema),
    async (req, res) => {
      const result = await service.sendInvite(
        param(req.params['interview_id']),
        req.body as SendInterviewInviteRequest,
        getCurrentUserId(),
      );
      res.json(result);
    },
  );

  return router;
}
