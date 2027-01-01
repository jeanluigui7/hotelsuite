import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Application } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { logger } from './config/logger';
import { errorHandler, notFoundHandler } from './middlewares/error-handler';
import { auditLogger } from './middlewares/audit.middleware';
import { authLimiter, globalLimiter } from './middlewares/rate-limit.middleware';
import { healthRouter } from './modules/health/health.routes';
import { authRouter } from './modules/auth/auth.routes';
import { branchesRouter } from './modules/branches/branches.routes';
import { rolesRouter } from './modules/roles/roles.routes';
import { usersRouter } from './modules/users/users.routes';
import { roomAttributesRouter } from './modules/room-attributes/room-attributes.routes';
import { roomTypesRouter } from './modules/room-types/room-types.routes';
import { clientTiersRouter } from './modules/client-tiers/client-tiers.routes';
import { guestsRouter } from './modules/guests/guests.routes';
import { loyaltyRouter } from './modules/loyalty/loyalty.routes';
import { ratesRouter } from './modules/rates/rates.routes';
import { areasRouter } from './modules/areas/areas.routes';
import { dotacionRouter } from './modules/dotacion/dotacion.routes';
import { roomInventoryRouter } from './modules/room-inventory/room-inventory.routes';
import { roomCleaningRouter } from './modules/room-cleaning/room-cleaning.routes';
import { laundryRouter } from './modules/laundry/laundry.routes';
import { inventoryMapRouter } from './modules/inventory-map/inventory-map.routes';
import { subWarehousesRouter } from './modules/subwarehouses/subwarehouses.routes';
import { reniecRouter } from './modules/reniec/reniec.routes';
import { inventoryCategoriesRouter } from './modules/inventory-categories/inventory-categories.routes';
import { itemsRouter } from './modules/items/items.routes';
import { serviceCatalogRouter } from './modules/service-catalog/service-catalog.routes';
import { schedulesRouter } from './modules/schedules/schedules.routes';
import { roleShiftsRouter } from './modules/role-shifts/role-shifts.routes';
import { shiftLogsRouter } from './modules/shift-logs/shift-logs.routes';
import { roomsRouter } from './modules/rooms/rooms.routes';
import { staysRouter } from './modules/stays/stays.routes';
import { reservationsRouter } from './modules/reservations/reservations.routes';
import { advancesRouter } from './modules/advances/advances.routes';
import { proformasRouter } from './modules/proformas/proformas.routes';
import { observationsRouter } from './modules/observations/observations.routes';
import { conciergeRouter } from './modules/concierge/concierge.routes';
import { productsRouter } from './modules/products/products.routes';
import { cashRouter } from './modules/cash/cash.routes';
import { salesRouter } from './modules/sales/sales.routes';
import { foliosRouter } from './modules/folios/folios.routes';
import { invoicesRouter } from './modules/invoices/invoices.routes';
import { notesRouter } from './modules/notes/notes.routes';
import { fiscalRouter } from './modules/fiscal/fiscal.routes';
import { printingRouter } from './modules/printing/printing.routes';
import { printAgentRouter, printQueueRouter } from './modules/print-queue/print-queue.routes';
import { warehousesRouter } from './modules/warehouses/warehouses.routes';
import { movementsRouter } from './modules/movements/movements.routes';
import { adjustmentsRouter } from './modules/adjustments/adjustments.routes';
import { productsCleaningRouter } from './modules/products-cleaning/products-cleaning.routes';
import { reconciliationsRouter } from './modules/reconciliations/reconciliations.routes';
import { changeCreditsRouter } from './modules/change-credits/change-credits.routes';
import { workShiftsRouter } from './modules/work-shifts/work-shifts.routes';
import { masterFoliosRouter } from './modules/master-folios/master-folios.routes';
import { suppliersRouter } from './modules/suppliers/suppliers.routes';
import { purchasesRouter } from './modules/purchases/purchases.routes';
import { logisticsRouter } from './modules/logistics/logistics.routes';
import { checklistRouter } from './modules/checklist/checklist.routes';
import { housekeepingRouter } from './modules/housekeeping/housekeeping.routes';
import { maintenanceRouter } from './modules/maintenance/maintenance.routes';
import { revisionsRouter } from './modules/revisions/revisions.routes';
import { laundryMachinesRouter } from './modules/laundry-machines/laundry-machines.routes';
import { laundryTasksRouter } from './modules/laundry-tasks/laundry-tasks.routes';
import { attendanceRouter } from './modules/attendance/attendance.routes';
import { activityLogRouter } from './modules/activity-log/activity-log.routes';
import { performanceRouter } from './modules/performance/performance.routes';
import { biometricsRouter } from './modules/biometrics/biometrics.routes';
import { biometricsAgentRouter } from './modules/biometrics/biometrics-agent.routes';
import { biometricsAdmsRouter } from './modules/biometrics/biometrics-adms.routes';
import { fpLoginRouter } from './modules/fingerprint-login/fp-login.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { whatsappRouter } from './modules/whatsapp/whatsapp.routes';
import { waWebhookRouter } from './modules/whatsapp/wa-webhook.routes';
import { whatsappConfigRouter } from './modules/whatsapp-config/whatsapp-config.routes';
import { wifiConfigRouter } from './modules/wifi-config/wifi-config.routes';
import { remindersRouter } from './modules/reminders/reminders.routes';
import { publicRouter } from './modules/public/public.routes';
import { landingRouter } from './modules/landing/landing.routes';
import { webRouter } from './modules/web/web.routes';
import { MEDIA_ROOT } from './modules/web/media.storage';
import { dashboardRouter } from './modules/dashboard/dashboard.routes';
import { inventoryConfigRouter } from './modules/inventory-config/inventory-config.routes';
import { wifiRouter } from './modules/wifi/wifi.routes';
import { pernoctaRouter } from './modules/pernocta/pernocta.routes';
import { operationsConfigRouter } from './modules/operations-config/operations-config.routes';
import { reservationsConfigRouter } from './modules/reservations-config/reservations-config.routes';
import { deviceAccessRouter } from './modules/device-access/device-access.routes';
import { sessionsRouter } from './modules/sessions/sessions.routes';
import { faultTypesRouter } from './modules/fault-types/fault-types.routes';
import { ticketsConfigRouter } from './modules/tickets-config/tickets-config.routes';
import { servicesRouter } from './modules/services/services.routes';
import { receptionInventoryRouter } from './modules/reception-inventory/reception-inventory.routes';
import { cleaningRouter } from './modules/cleaning/cleaning.routes';
import { linenAdminRouter } from './modules/linen-admin/linen-admin.routes';
import { linenRegularizationRouter } from './modules/linen-regularization/linen-regularization.routes';
import { frigobarRouter } from './modules/frigobar/frigobar.routes';
import { frigobarReviewRouter } from './modules/frigobar-review/frigobar-review.routes';
import { customRateBlockRouter } from './modules/custom-rate-block/custom-rate-block.routes';
import { receptionPermsRouter } from './modules/reception-permissions/reception-permissions.routes';

export function createApp(): Application {
  const app = express();

  // In production the request goes through two internal proxies (Caddy → nginx → API), both on the
  // private Docker network. Trusting only ONE hop made req.ip = Caddy's address for every visitor, so
  // all per-connection limits (global limiter, public booking/events) were shared by everybody.
  // Trust loopback + private/link-local addresses: req.ip becomes the first public address from the
  // right of X-Forwarded-For. Caddy overwrites any X-Forwarded-For sent by the visitor (verified), so
  // it cannot be spoofed. Also works unchanged with a single proxy or none (local dev).
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);

  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '8mb' })); // permite fotos comprimidas (revisiones de mantenimiento)
  app.use(express.urlencoded({ extended: true, limit: '8mb' }));
  app.use(cookieParser());
  app.use(pinoHttp({ logger }));
  app.use(auditLogger());

  // Rate limiting: global + stricter on login only (por correo, no por IP).
  // /auth/refresh queda solo bajo el límite global: es automático y el hotel comparte una IP.
  // El huellero (ADMS/iclock) consulta con alta frecuencia y sale por el mismo NAT que el personal:
  // se monta ANTES del limitador global y queda exento para no agotar el cupo de la IP del hotel.
  app.use('/api', biometricsAdmsRouter);
  // Webhook de WhatsApp (Evolution API): firmado por HMAC, sin JWT y fuera del límite global.
  app.use('/api', waWebhookRouter);
  // Puente de impresión (agente local): token propio, sin JWT; long-poll desde la IP del hotel → sin límite global.
  app.use('/api', printAgentRouter);
  // Biblioteca multimedia de la web (FASE 02): archivos públicos, inmutables (el nombre lleva la versión).
  // Fuera del límite global: la página pública carga varias imágenes por visita desde la IP del huésped.
  app.use(
    '/api/media',
    express.static(MEDIA_ROOT, {
      index: false,
      dotfiles: 'deny',
      immutable: true,
      maxAge: '365d',
      setHeaders: (res) => res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'),
    }),
    (_req: express.Request, res: express.Response) => { res.status(404).end(); },
  );
  app.use('/api', globalLimiter);
  app.use('/api/auth/login', authLimiter);

  // Routes (mounted under /api). New module routers are added here per phase.
  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  // Login/logout por huella: endpoints públicos (pre-sesión) y autenticados. Va junto a auth.
  app.use('/api', fpLoginRouter);
  // Público (sin auth) ANTES de los routers protegidos: como todos se montan en
  // /api y los protegidos aplican authenticate() a nivel de router, si el público
  // fuera después, /api/public/* chocaría con un authenticate() y devolvería 401.
  app.use('/api', publicRouter);
  app.use('/api', branchesRouter);
  app.use('/api', rolesRouter);
  app.use('/api', usersRouter);
  app.use('/api', roomAttributesRouter);
  app.use('/api', roomTypesRouter);
  app.use('/api', clientTiersRouter);
  app.use('/api', guestsRouter);
  app.use('/api', loyaltyRouter);
  app.use('/api', ratesRouter);
  app.use('/api', areasRouter);
  app.use('/api', dotacionRouter);
  app.use('/api', roomInventoryRouter);
  app.use('/api', roomCleaningRouter);
  app.use('/api', laundryRouter);
  app.use('/api', inventoryMapRouter);
  app.use('/api', subWarehousesRouter);
  app.use('/api', reniecRouter);
  app.use('/api', inventoryCategoriesRouter);
  app.use('/api', itemsRouter);
  app.use('/api', serviceCatalogRouter);
  app.use('/api', schedulesRouter);
  app.use('/api', roleShiftsRouter);
  app.use('/api', shiftLogsRouter);
  app.use('/api', roomsRouter);
  app.use('/api', staysRouter);
  app.use('/api', reservationsRouter);
  app.use('/api', advancesRouter);
  app.use('/api', proformasRouter);
  app.use('/api', observationsRouter);
  app.use('/api', conciergeRouter);
  app.use('/api', productsRouter);
  app.use('/api', cashRouter);
  app.use('/api', salesRouter);
  app.use('/api', foliosRouter);
  app.use('/api', invoicesRouter);
  app.use('/api', notesRouter);
  app.use('/api', fiscalRouter);
  app.use('/api', printingRouter);
  app.use('/api', printQueueRouter);
  app.use('/api', warehousesRouter);
  app.use('/api', inventoryConfigRouter);
  app.use('/api', movementsRouter);
  app.use('/api', adjustmentsRouter);
  app.use('/api', productsCleaningRouter);
  app.use('/api', reconciliationsRouter);
  app.use('/api', changeCreditsRouter);
  app.use('/api', workShiftsRouter);
  app.use('/api', masterFoliosRouter);
  app.use('/api', suppliersRouter);
  app.use('/api', purchasesRouter);
  app.use('/api', logisticsRouter);
  app.use('/api', checklistRouter);
  app.use('/api', housekeepingRouter);
  app.use('/api', maintenanceRouter);
  app.use('/api', revisionsRouter);
  app.use('/api', laundryMachinesRouter);
  app.use('/api', laundryTasksRouter);
  app.use('/api', attendanceRouter);
  app.use('/api', activityLogRouter);
  app.use('/api', performanceRouter);
  app.use('/api', biometricsRouter);
  app.use('/api', biometricsAgentRouter); // agente local del huellero (auth por token, sin JWT)
  app.use('/api', reportsRouter);
  app.use('/api', dashboardRouter);
  app.use('/api', whatsappRouter);
  app.use('/api', whatsappConfigRouter);
  app.use('/api', wifiConfigRouter);
  app.use('/api', remindersRouter);
  app.use('/api', wifiRouter);
  app.use('/api', pernoctaRouter);
  app.use('/api', operationsConfigRouter);
  app.use('/api', reservationsConfigRouter);
  app.use('/api', deviceAccessRouter);
  app.use('/api', sessionsRouter);
  app.use('/api', faultTypesRouter);
  app.use('/api', ticketsConfigRouter);
  app.use('/api', servicesRouter);
  app.use('/api', receptionInventoryRouter);
  app.use('/api', cleaningRouter);
  app.use('/api', linenAdminRouter);
  app.use('/api', linenRegularizationRouter);
  app.use('/api', frigobarRouter);
  app.use('/api', frigobarReviewRouter);
  app.use('/api', customRateBlockRouter);
  app.use('/api', receptionPermsRouter);
  app.use('/api', landingRouter);
  app.use('/api', webRouter);

  // Fallbacks
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
