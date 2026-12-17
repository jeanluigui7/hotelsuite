import { createHmac, timingSafeEqual } from 'crypto';
import { env } from '../../config/env';

/**
 * Firma del webhook por instancia: la URL que se entrega a Evolution lleva un token
 * HMAC(WA_WEBHOOK_SECRET, instanceId). El endpoint es público (sin JWT), así que solo
 * acepta eventos cuyo token coincide.
 */
export function webhookToken(instanceId: string): string | null {
  if (!env.WA_WEBHOOK_SECRET) return null;
  return createHmac('sha256', env.WA_WEBHOOK_SECRET).update(`wa-webhook:${instanceId}`).digest('hex');
}

export function webhookUrlFor(instanceId: string): string | null {
  const token = webhookToken(instanceId);
  if (!token || !env.WA_WEBHOOK_BASE) return null;
  return `${env.WA_WEBHOOK_BASE.replace(/\/+$/, '')}/api/whatsapp/webhook/evolution/${instanceId}/${token}`;
}

export function verifyWebhookToken(instanceId: string, token: string): boolean {
  const expected = webhookToken(instanceId);
  if (!expected || !/^[a-f0-9]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token, 'hex'));
}
