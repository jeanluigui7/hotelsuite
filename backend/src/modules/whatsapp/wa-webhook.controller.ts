import type { Request, Response } from 'express';
import { verifyWebhookToken } from './wa-webhook-token';
import { waWebhookService } from './wa-webhook.service';

export const waWebhookController = {
  /** Evolution → PMS. Responde 200 enseguida; el evento se procesa en segundo plano. */
  async evolution(req: Request, res: Response): Promise<void> {
    const { instanceId, token } = req.params;
    if (!verifyWebhookToken(instanceId, token)) {
      res.status(404).json({ data: null, meta: null, error: { message: 'Not found' } });
      return;
    }
    res.status(200).json({ data: { received: true }, meta: null, error: null });
    setImmediate(() => {
      void waWebhookService.handle(instanceId, (req.body ?? {}) as Record<string, unknown>);
    });
  },
};
