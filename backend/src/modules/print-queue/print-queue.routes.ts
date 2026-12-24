import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { printAgentController, printQueueController } from './print-queue.controller';

/** Admin panel for print bridges and the print queue (Configuración › Tickets › Impresión). */
export const printQueueRouter = Router();
printQueueRouter.use('/print-queue', authenticate(), tenant());

printQueueRouter.get('/print-queue/agents', requirePermission('settings', 'view'), asyncHandler(printQueueController.listAgents));
printQueueRouter.post('/print-queue/agents', requirePermission('settings', 'create'), asyncHandler(printQueueController.createAgent));
printQueueRouter.patch('/print-queue/agents/:id', requirePermission('settings', 'edit'), asyncHandler(printQueueController.updateAgent));
printQueueRouter.post('/print-queue/agents/:id/token', requirePermission('settings', 'edit'), asyncHandler(printQueueController.rotateToken));
printQueueRouter.delete('/print-queue/agents/:id', requirePermission('settings', 'delete'), asyncHandler(printQueueController.removeAgent));
printQueueRouter.get('/print-queue/jobs', requirePermission('settings', 'view'), asyncHandler(printQueueController.listJobs));
printQueueRouter.post('/print-queue/jobs/test', requirePermission('settings', 'edit'), asyncHandler(printQueueController.testPrint));
printQueueRouter.post('/print-queue/jobs/:id/retry', requirePermission('settings', 'edit'), asyncHandler(printQueueController.retryJob));
printQueueRouter.post('/print-queue/jobs/:id/cancel', requirePermission('settings', 'edit'), asyncHandler(printQueueController.cancelJob));

/**
 * Print bridge endpoints. NO authenticate()/tenant(): the bridge is a machine and authenticates with
 * the `x-print-agent-token` header. Mounted BEFORE the protected routers and the global rate limiter
 * (it long-polls from the hotel's shared IP).
 */
export const printAgentRouter = Router();
printAgentRouter.post('/print-agent/heartbeat', asyncHandler(printAgentController.heartbeat));
printAgentRouter.get('/print-agent/jobs', asyncHandler(printAgentController.pull));
printAgentRouter.post('/print-agent/jobs/:id/ack', asyncHandler(printAgentController.ack));
