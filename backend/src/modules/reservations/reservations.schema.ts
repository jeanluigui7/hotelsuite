import { z } from 'zod';
import { SELECTABLE_PAYMENT_METHODS, PAYMENT_REFERENCE_REQUIRED, requiresReference } from '../../shared/payments';
import { TERMS_MAX } from '../reservations-config/reservations-config.service';

/** Medio de pago del catálogo único del PMS (mismo que Caja). */
const medioSchema = z.enum(SELECTABLE_PAYMENT_METHODS, { errorMap: () => ({ message: 'Medio de pago inválido' }) });
const refOk = (p: { medio: string; operacion?: string | null }): boolean => !requiresReference(p.medio) || !!(p.operacion && p.operacion.trim());

const huespedSchema = z.object({
  guestId: z.string().optional().nullable(),
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).optional().nullable(),
  documentType: z.string().max(20).optional().nullable(),
  documentNumber: z.string().max(40).optional().nullable(),
  nationality: z.string().max(60).optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
});

const habitacionSchema = z.object({
  roomTypeId: z.string().min(1),
  roomTypeName: z.string().max(120).optional().nullable(),
  roomId: z.string().min(1).optional().nullable(),
  roomNumber: z.string().max(40).optional().nullable(),
  rateId: z.string().min(1).optional().nullable(),
  precio: z.coerce.number().min(0).optional().nullable(),
  // Pernocte: precio por noche (el servidor calcula total = noche × noches). Null = precio total pactado.
  precioNoche: z.coerce.number().min(0).optional().nullable(),
  adults: z.coerce.number().int().min(1).default(1),
  children: z.coerce.number().int().min(0).default(0),
  requisitos: z.array(z.string().max(120)).default([]),
  preferencias: z.array(z.string().max(120)).default([]),
  huespedes: z.array(huespedSchema).default([]),
});

const contactoSchema = z.object({
  tipo: z.enum(['PERSONA', 'EMPRESA']).default('PERSONA'),
  guestId: z.string().optional().nullable(),
  documentType: z.string().max(20).optional().nullable(),
  documentNumber: z.string().max(40).optional().nullable(),
  nombre: z.string().max(160).optional().nullable(),
  // Fase 1 · nombres separados cuando vienen de RENIEC/SUNAT (para registrar al cliente sin duplicar).
  firstName: z.string().max(160).optional().nullable(),
  lastName: z.string().max(120).optional().nullable(),
  telefono: z.string().max(30).optional().nullable(),
  telefonoAlt: z.string().max(30).optional().nullable(),
  email: z.string().max(160).optional().nullable(),
});

const cocheraSchema = z.object({
  requiere: z.boolean().default(false),
  vehiculos: z.coerce.number().int().min(0).default(0),
  estado: z.enum(['SOLICITADA', 'CONFIRMADA']).default('SOLICITADA'),
  precio: z.coerce.number().min(0).optional().nullable(),
  placas: z.array(z.string().max(20)).default([]),
});

const pagoSchema = z
  .object({
    importe: z.coerce.number().positive(),
    medio: medioSchema,
    destino: z.string().max(120).optional().nullable(),
    operacion: z.string().max(120).optional().nullable(),
    observacion: z.string().max(300).optional().nullable(),
    fecha: z.coerce.date().optional(),
    // R1-B4 · null/omitido = lo que digan las Políticas para el medio.
    porVerificar: z.boolean().optional().nullable(),
  })
  .refine(refOk, { message: PAYMENT_REFERENCE_REQUIRED, path: ['operacion'] });

const programadoSchema = z.object({
  vence: z.coerce.date().optional().nullable(),
  modo: z.enum(['FIJO', 'PORCENTAJE']).default('PORCENTAJE'),
  valor: z.coerce.number().min(0),
  base: z.enum(['TOTAL', 'SALDO']).default('TOTAL'),
});

const condicionesSchema = z.object({
  politicaNombre: z.string().max(160).optional().nullable(),
  politicaVersion: z.string().max(40).optional().nullable(),
  adelantoRequerido: z.coerce.number().min(0).optional().nullable(),
  // Legado: texto libre de plazo; se guarda como condiciones de pago si no llega `pago`.
  plazoPago: z.string().max(TERMS_MAX).optional().nullable(),
  venceTentativaAt: z.coerce.date().optional().nullable(),
  // FASE 2 · textos de condiciones (vacío/null = los de Políticas al crear; al editar se conservan los congelados).
  pago: z.string().max(TERMS_MAX).optional().nullable(),
  cancelacion: z.string().max(TERMS_MAX).optional().nullable(),
  reprogramacion: z.string().max(TERMS_MAX).optional().nullable(),
  noShow: z.string().max(TERMS_MAX).optional().nullable(),
  aceptacionTexto: z.string().max(TERMS_MAX).optional().nullable(),
  aceptacion: z.enum(['PENDIENTE', 'REGISTRADA']).default('PENDIENTE'),
});

/** FASE 2 · datos anticipados para comprobante (solo informativos: NO disparan emisión electrónica). */
const comprobanteSchema = z.object({
  tipo: z.enum(['BOLETA', 'FACTURA', 'DESPUES']).default('DESPUES'),
  docType: z.string().max(20).optional().nullable(),
  docNumber: z.string().max(40).optional().nullable(),
  nombre: z.string().max(200).optional().nullable(),
  direccion: z.string().max(300).optional().nullable(),
});

export const createReservationSchema = z.object({
  codigo: z.string().max(40).optional().nullable(),
  // El estado lo DERIVA el servidor del abono vs. el adelanto mínimo (Políticas); se acepta por compatibilidad.
  estado: z.enum(['TENTATIVA', 'CONFIRMADA']).optional(),
  modalidad: z.enum(['HORAS', 'PERNOCTE']).default('PERNOCTE'),
  entradaAt: z.coerce.date(),
  salidaAt: z.coerce.date(),
  origen: z.enum(['RECEPCION', 'WHATSAPP', 'TELEFONO_FIJO', 'CELULAR', 'WEB', 'OTA', 'OTRO']).default('RECEPCION'),
  contacto: contactoSchema,
  habitaciones: z.array(habitacionSchema).min(1),
  cochera: cocheraSchema.optional(),
  pagos: z.array(pagoSchema).default([]),
  pagosProgramados: z.array(programadoSchema).default([]),
  condiciones: condicionesSchema.optional(),
  comprobante: comprobanteSchema.optional(),
  notaInterna: z.string().max(500).optional().nullable(),
  observacionCliente: z.string().max(500).optional().nullable(),
  /**
   * R3 · tolerancia de llegada acordada (minutos); null = la de Políticas (FASE 2: se congela igual
   * en la reserva con el valor vigente al crearla).
   */
  toleranciaMin: z.coerce.number().int().min(0).max(720).optional().nullable(),
});

export const updateReservationSchema = createReservationSchema;

/** Alta de un pago recibido a una reserva existente (desde el detalle). */
export const addPaymentSchema = pagoSchema;
export type AddPaymentDto = z.infer<typeof addPaymentSchema>;

/** Cambios de estado puntuales desde el detalle. */
export const changeStatusSchema = z.object({
  estado: z.enum(['CONFIRMADA', 'CANCELADA', 'NO_SHOW', 'VENCIDA']),
  motivo: z.string().max(300).optional().nullable(),
});

export const availabilityQuerySchema = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  roomTypeId: z.string().optional(),
  requisitos: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (Array.isArray(v) ? v : v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])),
  prepMin: z.coerce.number().int().min(0).optional(),
  vehicles: z.coerce.number().int().min(0).optional(),
  excludeReservationId: z.string().optional(),
  excludeUnitId: z.string().optional(),
});

/** R1-B2 · asignar (o quitar) el número de habitación a una unidad de la reserva. */
export const assignRoomSchema = z.object({
  roomId: z.string().min(1).nullable(),
});
export type AssignRoomDto = z.infer<typeof assignRoomSchema>;

export type AvailabilityQueryDto = z.infer<typeof availabilityQuerySchema>;
export type CreateReservationDto = z.infer<typeof createReservationSchema>;
export type UpdateReservationDto = z.infer<typeof updateReservationSchema>;
export const cancelReservationSchema = z.object({
  rooms: z.array(z.string()).optional(),
  motivo: z.string().max(300).optional().nullable(),
});

export type ChangeStatusDto = z.infer<typeof changeStatusSchema>;
export type CancelReservationDto = z.infer<typeof cancelReservationSchema>;

// ETAPA 5 · registro (bitácora) de compartir un documento por WhatsApp/correo (click-to-send).
export const shareReservationSchema = z.object({
  canal: z.enum(['WHATSAPP', 'CORREO']),
  to: z.string().min(1).max(160),
  docTipo: z.string().max(40).default('TENTATIVA'),
});
export type ShareReservationDto = z.infer<typeof shareReservationSchema>;

/** R1-B3 · Aviso al cliente tras resolver un conflicto de alquiler con su reserva. */
export const notifyReservationSchema = z.object({
  // R2-A · CANCELACION_CLIENTE / CANCELACION_HOSPEDAJE / NO_SHOW / TENTATIVA_VENCIDA tras la gestión.
  evento: z.enum(['REASIGNADA', 'SIN_NUMERO', 'CANCELADA', 'CANCELACION_CLIENTE', 'CANCELACION_HOSPEDAJE', 'NO_SHOW', 'TENTATIVA_VENCIDA', 'REPROGRAMADA', 'REPROGRAMADA_SIN_FECHA', 'RECORDATORIO', 'PAGO_PENDIENTE', 'RETRASO']),
  rescheduleId: z.string().min(1).optional(),
  unitId: z.string().min(1).optional(),
  settlementId: z.string().min(1).optional(),
  // AUTO: Evolution si está conectado (si no, devuelve el enlace wa.me). ENLACE_ABIERTO: el navegador abrió wa.me.
  modo: z.enum(['AUTO', 'ENLACE_ABIERTO']).default('AUTO'),
});
export type NotifyReservationDto = z.infer<typeof notifyReservationSchema>;

/** R1-B4 · Conciliar un pago con la caja abierta (el efectivo exige confirmar la recepción física). */
export const conciliatePaymentSchema = z.object({ confirmoEfectivo: z.boolean().optional() });
export type ConciliatePaymentDto = z.infer<typeof conciliatePaymentSchema>;
/** R1-B4 · Anular un registro de pago por verificar (motivo obligatorio). */
export const voidPaymentSchema = z.object({ motivo: z.string().trim().min(5, 'Indica el motivo de la anulación (mínimo 5 caracteres).').max(300) });
export type VoidPaymentDto = z.infer<typeof voidPaymentSchema>;

/** R2-A · Gestión del dinero al cancelar / No show / tentativa vencida. */
export const settlementKindSchema = z.enum(['CANCELACION_CLIENTE', 'CANCELACION_HOSPEDAJE', 'NO_SHOW', 'TENTATIVA_VENCIDA']);
export type SettlementKind = z.infer<typeof settlementKindSchema>;
const refundMethod = z.enum(['CASH', 'YAPE', 'CARD', 'TRANSFER', 'PLIN', 'OTHER']);
const money = z.coerce.number().min(0).max(1_000_000);

export const settlementPreviewSchema = z.object({
  tipo: settlementKindSchema,
  rooms: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(z.string().min(1)).max(50).optional()),
});

export const settleReservationSchema = z.object({
  tipo: settlementKindSchema,
  rooms: z.array(z.string().min(1)).max(50).optional(),
  motivo: z.string().trim().min(3, 'Indica el motivo.').max(500),
  observaciones: z.string().trim().max(1000).optional().nullable(),
  /** Solo cancelación parcial: abono asignado a las habitaciones canceladas (por defecto, proporcional). */
  importeGestionado: money.optional().nullable(),
  retener: money,
  devolver: money,
  notaExcepcion: z.string().trim().max(500).optional().nullable(),
  devolucion: z
    .object({
      modo: z.enum(['AHORA', 'PENDIENTE']),
      medio: refundMethod,
      operacion: z.string().trim().max(100).optional().nullable(),
      nota: z.string().trim().max(500).optional().nullable(),
      confirmoEfectivo: z.boolean().optional().nullable(),
    })
    .optional()
    .nullable(),
});
export type SettleReservationDto = z.infer<typeof settleReservationSchema>;

export const executeRefundSchema = z.object({
  medio: refundMethod,
  operacion: z.string().trim().max(100).optional().nullable(),
  nota: z.string().trim().max(500).optional().nullable(),
  confirmoEfectivo: z.boolean().optional().nullable(),
});
export type ExecuteRefundDto = z.infer<typeof executeRefundSchema>;

export const moneySummaryQuerySchema = z.object({
  desde: z.string().optional(),
  hasta: z.string().optional(),
});

/** R2-B · Reprogramación con nueva fecha (misma reserva, pagos conservados). */
export const reschedulePreviewSchema = z.object({
  entradaAt: z.coerce.date(),
  salidaAt: z.coerce.date(),
  liberarNumeros: z.preprocess((v) => v === true || v === 'true' || v === '1', z.boolean()).optional(),
});
export type ReschedulePreviewQuery = z.infer<typeof reschedulePreviewSchema>;
export const rescheduleDatedSchema = z.object({
  entradaAt: z.coerce.date(),
  salidaAt: z.coerce.date(),
  liberarNumeros: z.boolean().optional(),
  motivo: z.string().trim().min(3, 'Indica el motivo.').max(500),
  aceptacionCliente: z.boolean().optional().nullable(),
  excedenteAAnticipo: z.boolean().optional().nullable(),
});
export type RescheduleDatedDto = z.infer<typeof rescheduleDatedSchema>;
/** R2-B · Reprogramación sin fecha: el abono pasa a saldo a favor (anticipo). */
export const rescheduleOpenSchema = z.object({
  motivo: z.string().trim().min(3, 'Indica el motivo.').max(500),
  aceptacionCliente: z.boolean().optional().nullable(),
});
export type RescheduleOpenDto = z.infer<typeof rescheduleOpenSchema>;
