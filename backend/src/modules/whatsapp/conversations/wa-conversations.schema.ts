import { z } from 'zod';

export const listConversationsSchema = z.object({
  q: z.string().trim().max(80).optional(),
  /** active = «Conversaciones» (estadía/reserva vigente) · inactive = «Sin estadía activa». */
  scope: z.enum(['active', 'inactive', 'all']).default('all'),
  filter: z.enum(['all', 'unread', 'staying', 'reservations', 'lid', 'pending', 'archived']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(30),
});

export const resolveSchema = z.object({
  phone: z.string().trim().min(6).max(30),
  countryCode: z.string().trim().regex(/^\+?\d{1,4}$/).optional(),
});

export const messagesQuerySchema = z.object({
  before: z.coerce.date().optional(),
  since: z.coerce.date().optional(),
  take: z.coerce.number().int().min(5).max(100).default(40),
});

export const statusSchema = z.object({ status: z.enum(['OPEN', 'PENDING', 'ATTENDED', 'ARCHIVED']) });

export const sendConversationSchema = z
  .object({
    conversationId: z.string().uuid().optional(),
    phone: z.string().trim().min(6).max(30).optional(),
    countryCode: z.string().trim().regex(/^\+?\d{1,4}$/).optional(),
    name: z.string().trim().max(120).optional(),
    guestId: z.string().uuid().optional(),
    body: z.string().max(4000).optional(),
    attachment: z
      .object({
        name: z.string().trim().max(180).optional(),
        mime: z.string().trim().max(80),
        data: z.string().min(1).max(7_500_000), // base64 de hasta 5 MB
      })
      .optional(),
  })
  .refine((d) => d.conversationId || d.phone, { message: 'Indica la conversación o el número.' });

export type ListConversationsDto = z.infer<typeof listConversationsSchema>;
export type SendConversationDto = z.infer<typeof sendConversationSchema>;

export const guestSearchSchema = z.object({ q: z.string().trim().min(2).max(80) });
export const linkGuestSchema = z.object({ guestId: z.string().uuid() });
