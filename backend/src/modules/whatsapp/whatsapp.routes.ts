import { Router } from 'express';
import { asyncHandler } from '../../shared/async-handler';
import { authenticate } from '../../middlewares/auth.middleware';
import { tenant } from '../../middlewares/tenant.middleware';
import { requireAnyPermission, requirePermission } from '../../middlewares/rbac.middleware';
import { whatsappController as c } from './whatsapp.controller';
import { waEventsController as ev } from './events/wa-events.controller';
import { waConversationsController as conv } from './conversations/wa-conversations.controller';
import { waTemplatesController as tpl } from './templates/wa-templates.controller';

export const whatsappRouter = Router();

whatsappRouter.use(authenticate(), tenant());

// Instancias (administración: whatsappadmin)
whatsappRouter.get('/whatsapp/providers', requirePermission('whatsappadmin', 'view'), asyncHandler(c.providers));
whatsappRouter.get('/whatsapp/instances', requirePermission('whatsappadmin', 'view'), asyncHandler(c.listInstances));
whatsappRouter.get('/whatsapp/instances/:id', requirePermission('whatsappadmin', 'view'), asyncHandler(c.getInstance));
whatsappRouter.post('/whatsapp/instances', requirePermission('whatsappadmin', 'create'), asyncHandler(c.createInstance));
whatsappRouter.put('/whatsapp/instances/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.updateInstance));
whatsappRouter.post('/whatsapp/instances/:id/link', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.linkInstance));
whatsappRouter.post('/whatsapp/instances/:id/simulate-link', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.simulateLink));
whatsappRouter.post('/whatsapp/instances/:id/refresh', requirePermission('whatsappadmin', 'view'), asyncHandler(c.refreshInstance));
whatsappRouter.post('/whatsapp/instances/:id/sync', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.syncInstance));
whatsappRouter.post('/whatsapp/instances/:id/reconnect', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.reconnectInstance));
whatsappRouter.post('/whatsapp/instances/:id/disconnect', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.disconnectInstance));
whatsappRouter.post('/whatsapp/instances/:id/active', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.setActive));
whatsappRouter.post('/whatsapp/instances/:id/test', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.sendTest));
whatsappRouter.delete('/whatsapp/instances/:id', requirePermission('whatsappadmin', 'delete'), asyncHandler(c.removeInstance));

// Plantillas: las usa recepción (whatsapp:view); las administra whatsappadmin.
whatsappRouter.get('/whatsapp/templates', requireAnyPermission(['whatsapp', 'view'], ['whatsappadmin', 'view']), asyncHandler(c.listTemplates));
whatsappRouter.post('/whatsapp/templates', requirePermission('whatsappadmin', 'create'), asyncHandler(c.createTemplate));
whatsappRouter.put('/whatsapp/templates/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.updateTemplate));
whatsappRouter.delete('/whatsapp/templates/:id', requirePermission('whatsappadmin', 'delete'), asyncHandler(c.removeTemplate));

// Envío manual / historial / reintento
whatsappRouter.post('/whatsapp/send', requirePermission('whatsapp', 'create'), asyncHandler(c.send));
whatsappRouter.get('/whatsapp/logs', requirePermission('whatsappadmin', 'view'), asyncHandler(c.listLogs));
whatsappRouter.post('/whatsapp/messages/:id/retry', requirePermission('whatsapp', 'approve'), asyncHandler(c.retryMessage));

// Teléfono del admin para avisos de solicitudes (R5)
whatsappRouter.get('/whatsapp/notify-config', requirePermission('whatsappadmin', 'view'), asyncHandler(c.getNotifyConfig));
whatsappRouter.put('/whatsapp/notify-config', requirePermission('whatsappadmin', 'edit'), asyncHandler(c.setNotifyConfig));

// Mensajes automáticos al huésped + Notificaciones internas (configuración por sucursal)
whatsappRouter.get('/whatsapp/events/config', requirePermission('whatsappadmin', 'view'), asyncHandler(ev.get));
whatsappRouter.put('/whatsapp/events/config', requirePermission('whatsappadmin', 'edit'), asyncHandler(ev.update));
whatsappRouter.post('/whatsapp/events/preview', requirePermission('whatsappadmin', 'view'), asyncHandler(ev.preview));
whatsappRouter.post('/whatsapp/events/test', requirePermission('whatsappadmin', 'edit'), asyncHandler(ev.test));

// Conversaciones (bandeja + modal): ver = whatsapp:view · enviar = whatsapp:create · estado = whatsapp:edit
whatsappRouter.get('/whatsapp/conversations', requirePermission('whatsapp', 'view'), asyncHandler(conv.list));
whatsappRouter.get('/whatsapp/conversations/unread', requirePermission('whatsapp', 'view'), asyncHandler(conv.unread));
whatsappRouter.get('/whatsapp/conversations/resolve', requirePermission('whatsapp', 'view'), asyncHandler(conv.resolve));
whatsappRouter.post('/whatsapp/conversations/send', requirePermission('whatsapp', 'create'), asyncHandler(conv.send));
whatsappRouter.get('/whatsapp/conversations/guest-search', requirePermission('whatsapp', 'edit'), asyncHandler(conv.searchGuests));
whatsappRouter.get('/whatsapp/conversations/:id', requirePermission('whatsapp', 'view'), asyncHandler(conv.get));
whatsappRouter.post('/whatsapp/conversations/:id/link', requirePermission('whatsapp', 'edit'), asyncHandler(conv.link));
whatsappRouter.post('/whatsapp/conversations/:id/unlink', requirePermission('whatsappadmin', 'edit'), asyncHandler(conv.unlink));
whatsappRouter.get('/whatsapp/conversations/:id/messages', requirePermission('whatsapp', 'view'), asyncHandler(conv.messages));
whatsappRouter.post('/whatsapp/conversations/:id/read', requirePermission('whatsapp', 'view'), asyncHandler(conv.read));
whatsappRouter.post('/whatsapp/conversations/:id/status', requirePermission('whatsapp', 'edit'), asyncHandler(conv.status));
whatsappRouter.get('/whatsapp/messages/:id/media', requirePermission('whatsapp', 'view'), asyncHandler(conv.media));

// Plantillas y Atajos (Tanda 4.3): administra whatsappadmin:edit · usa el chat whatsapp:view/create.
whatsappRouter.get('/whatsapp/library/variables', requireAnyPermission(['whatsapp', 'view'], ['whatsappadmin', 'view']), asyncHandler(tpl.variables));
whatsappRouter.get('/whatsapp/library/categories', requirePermission('whatsappadmin', 'view'), asyncHandler(tpl.categories));
whatsappRouter.post('/whatsapp/library/categories', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.createCategory));
whatsappRouter.put('/whatsapp/library/categories/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.updateCategory));
whatsappRouter.delete('/whatsapp/library/categories/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.removeCategory));
whatsappRouter.get('/whatsapp/library/templates', requirePermission('whatsappadmin', 'view'), asyncHandler(tpl.list));
whatsappRouter.post('/whatsapp/library/templates', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.create));
whatsappRouter.get('/whatsapp/library/templates/:id', requirePermission('whatsappadmin', 'view'), asyncHandler(tpl.get));
whatsappRouter.put('/whatsapp/library/templates/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.update));
whatsappRouter.post('/whatsapp/library/templates/:id/active', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.setActive));
whatsappRouter.post('/whatsapp/library/templates/:id/duplicate', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.duplicate));
whatsappRouter.delete('/whatsapp/library/templates/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.remove));
whatsappRouter.post('/whatsapp/library/templates/:id/assets', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.addAsset));
whatsappRouter.put('/whatsapp/library/templates/:id/assets', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.setAssets));
whatsappRouter.post('/whatsapp/library/templates/:id/test', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.test));
whatsappRouter.get('/whatsapp/library/assets/:id', requireAnyPermission(['whatsapp', 'view'], ['whatsappadmin', 'view']), asyncHandler(tpl.asset));
whatsappRouter.get('/whatsapp/library/shortcuts', requirePermission('whatsappadmin', 'view'), asyncHandler(tpl.shortcuts));
whatsappRouter.get('/whatsapp/library/shortcut-options', requirePermission('whatsappadmin', 'view'), asyncHandler(tpl.shortcutOptions));
whatsappRouter.post('/whatsapp/library/shortcuts', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.createShortcut));
whatsappRouter.put('/whatsapp/library/shortcuts/order', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.reorderShortcuts));
whatsappRouter.put('/whatsapp/library/shortcuts/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.updateShortcut));
whatsappRouter.delete('/whatsapp/library/shortcuts/:id', requirePermission('whatsappadmin', 'edit'), asyncHandler(tpl.removeShortcut));
whatsappRouter.get('/whatsapp/conversations/:id/shortcuts', requirePermission('whatsapp', 'view'), asyncHandler(tpl.bar));
whatsappRouter.get('/whatsapp/conversations/:id/shortcuts/:shortcutId', requirePermission('whatsapp', 'view'), asyncHandler(tpl.open));
whatsappRouter.post('/whatsapp/conversations/:id/send-template', requirePermission('whatsapp', 'create'), asyncHandler(tpl.send));
