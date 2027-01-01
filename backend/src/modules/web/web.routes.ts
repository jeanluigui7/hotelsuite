import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requirePermission } from '../../middlewares/rbac.middleware';
import { webController } from './web.controller';
import { catalogController, mediaController, parseUpload, siteController } from './site.controller';
import { bookingController } from './booking.controller';
import { offersController } from './offers.controller';
import { statsController } from './stats.controller';
import { webConfigController } from './webconfig.controller';

/**
 * WEB Y RESERVAS ONLINE. Same permission family as the previous Landing config (settings):
 * view = ver · edit = editar borrador, subir archivos y publicar · delete = eliminar archivos.
 */
export const webRouter = Router();

webRouter.use('/web', authenticate(), tenant());

// FASE 01 — resumen (solo lectura)
webRouter.get('/web/summary', requirePermission('settings', 'view'), asyncHandler(webController.summary));

// FASE 02 — Diseño y contenido: borrador / publicación
webRouter.get('/web/site', requirePermission('settings', 'view'), asyncHandler(siteController.state));
webRouter.put('/web/site/draft', requirePermission('settings', 'edit'), asyncHandler(siteController.saveDraft));
webRouter.post('/web/site/publish', requirePermission('settings', 'edit'), asyncHandler(siteController.publish));
webRouter.post('/web/site/discard', requirePermission('settings', 'edit'), asyncHandler(siteController.discard));
webRouter.get('/web/site/publications', requirePermission('settings', 'view'), asyncHandler(siteController.publications));
webRouter.post('/web/site/publications/:id/restore', requirePermission('settings', 'edit'), asyncHandler(siteController.restore));

// FASE 02 — Biblioteca multimedia
webRouter.get('/web/media', requirePermission('settings', 'view'), asyncHandler(mediaController.list));
webRouter.post('/web/media', requirePermission('settings', 'edit'), parseUpload, asyncHandler(mediaController.upload));
webRouter.post('/web/media/:id/replace', requirePermission('settings', 'edit'), parseUpload, asyncHandler(mediaController.replace));
webRouter.patch('/web/media/:id', requirePermission('settings', 'edit'), asyncHandler(mediaController.update));
webRouter.delete('/web/media/:id', requirePermission('settings', 'delete'), asyncHandler(mediaController.remove));

// FASE 03 — Catálogo web (las decisiones se guardan en el mismo borrador de la web)
webRouter.get('/web/catalog/source', requirePermission('settings', 'view'), asyncHandler(catalogController.source));
webRouter.post('/web/catalog/preview', requirePermission('settings', 'view'), asyncHandler(catalogController.preview));
webRouter.post('/web/catalog/import-photos', requirePermission('settings', 'edit'), asyncHandler(catalogController.importPhotos));

// FASE 04 — Reservas online (las reglas se guardan en el mismo borrador; esto solo da el contexto)
webRouter.get('/web/booking/context', requirePermission('settings', 'view'), asyncHandler(bookingController.context));

// FASE 05 · Promociones y servicios (the draft/publish endpoints are the site ones).
webRouter.get('/web/offers/source', requirePermission('settings', 'view'), asyncHandler(offersController.source));

// FASE 06 · Estadísticas (solo lectura: eventos anónimos de la web + reservas con origen Web).
webRouter.get('/web/stats', requirePermission('settings', 'view'), asyncHandler(statsController.stats));

// FASE 07 · Configuración (se aplica al instante: estado, enlaces, privacidad).
webRouter.get('/web/config', requirePermission('settings', 'view'), asyncHandler(webConfigController.get));
webRouter.put('/web/config/status', requirePermission('settings', 'edit'), asyncHandler(webConfigController.setStatus));
webRouter.put('/web/config/links', requirePermission('settings', 'edit'), asyncHandler(webConfigController.setLinks));
webRouter.put('/web/config/privacy', requirePermission('settings', 'edit'), asyncHandler(webConfigController.setPrivacy));
