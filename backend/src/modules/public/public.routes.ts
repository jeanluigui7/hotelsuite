import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { publicController } from './public.controller';
import { bookingController } from '../web/booking.controller';
import { statsController } from '../web/stats.controller';
import { webConfigController } from '../web/webconfig.controller';
import { bookingQuoteLimiter, bookingRequestLimiter, webEventLimiter } from '../../middlewares/rate-limit.middleware';

// PUBLIC endpoints — no authentication, for the landing pages. Read-only except the reservation
// request (WEB · FASE 04), which creates a TENTATIVE reservation through the Reservas module.
export const publicRouter = Router();

publicRouter.get('/public/branches/:id', asyncHandler(publicController.branch));
publicRouter.get('/public/branches/:id/rooms', asyncHandler(publicController.rooms));
publicRouter.get('/public/branches/:id/landing', asyncHandler(publicController.landing));

// WEB · FASE 04 — Reservas online (only when the published web has online booking turned on).
publicRouter.get('/public/branches/:id/booking/quote', bookingQuoteLimiter, asyncHandler(bookingController.quote));
publicRouter.post('/public/branches/:id/booking/requests', bookingRequestLimiter, asyncHandler(bookingController.request));

// WEB · FASE 06 — anonymous measurement of the page (no IP, no cookies, no personal data).
publicRouter.post('/public/branches/:id/events', webEventLimiter, asyncHandler(statsController.track));

// WEB · FASE 07 — short link (/w/<slug> → HTML with preview tags, rewritten by nginx), home of the main
// address, slug resolution for the app route and the privacy policy.
publicRouter.get('/public/share/:slug', asyncHandler(webConfigController.share));
publicRouter.get('/public/web/:slug', asyncHandler(webConfigController.resolve));
publicRouter.get('/public/home', asyncHandler(webConfigController.home));
publicRouter.get('/public/branches/:id/privacy', asyncHandler(webConfigController.privacy));
