import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { waWebhookController } from './wa-webhook.controller';

/**
 * Webhook de Evolution API: SIN JWT (lo llama el servidor de WhatsApp), autenticado por el token
 * HMAC de la URL. Se monta antes del limitador global (un chat activo genera muchos eventos).
 */
export const waWebhookRouter = Router();

waWebhookRouter.post('/whatsapp/webhook/evolution/:instanceId/:token', asyncHandler(waWebhookController.evolution));
