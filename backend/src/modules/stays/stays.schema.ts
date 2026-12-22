import { z } from 'zod';
import { PAYMENT_METHODS, PAYMENT_REFERENCE_REQUIRED, hasRequiredReference } from '../../shared/payments';
import { saleItemSchema, salePaymentSchema } from '../sales/sales.schema';

const newGuestSchema = z.object({
  documentType: z.enum(['DNI', 'RUC', 'PASAPORTE', 'CE', 'DNI_EXT']).default('DNI'),
  documentNumber: z.string().min(3).max(20),
  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).optional().or(z.literal('')),
  phone: z.string().max(30).optional().or(z.literal('')),
  email: z.string().email().max(160).optional().or(z.literal('')),
  // Extranjeros: nacionalidad y foto del documento físico (data URL, obligatoria por regla).
  nationality: z.string().max(120).optional().or(z.literal('')),
  documentPhotoUrl: z.string().max(6_000_000).optional().or(z.literal('')),
});

export const checkInSchema = z
  .object({
    roomId: z.string().min(1),
    // rateId opcional: si no viene, es "Tarifa personalizada" (salida + precio propios).
    rateId: z.string().min(1).optional(),
    tierId: z.string().min(1).optional().nullable(),
    guestId: z.string().min(1).optional(),
    newGuest: newGuestSchema.optional(),
    additionalGuestIds: z.array(z.string().min(1)).default([]),
    adults: z.coerce.number().int().min(1).default(1),
    children: z.coerce.number().int().min(0).default(0),
    vehiclePlate: z.string().max(20).optional().or(z.literal('')),
    notes: z.string().max(500).optional().or(z.literal('')),
    // Pernoctación / día hotelero: nº de noches y precio final editable.
    nights: z.coerce.number().int().min(1).max(60).optional(),
    priceOverride: z.coerce.number().min(0).optional(),
    // Early check-in opcional (solo aplica el cargo si se marca).
    earlyCheckin: z.coerce.boolean().optional().default(false),
    // Tarifa personalizada: fecha/hora de salida elegida por el usuario.
    customCheckoutAt: z.coerce.date().optional(),
    // Si el check-in cumple una reserva, su id (exime el bloqueo por margen de esa reserva).
    reservationId: z.string().min(1).optional(),
    // Autorización expresa Admin/Gerente para usar personalizada bloqueada (motivo obligatorio).
    customRateReason: z.string().max(300).optional().or(z.literal('')),
    // R1-B3 · Cobro del check-in en la MISMA operación: el servidor arma la línea del saldo de la
    // tarifa (precio − abono acreditado) y valida las condiciones de ingreso antes de ocupar.
    sale: z
      .object({
        items: z.array(saleItemSchema).default([]),
        payments: z.array(salePaymentSchema).default([]),
        sourceArea: z.enum(['PRODUCTS', 'RECEPTION', 'FRIGOBAR']).optional(),
        opToken: z.string().min(8).max(80).optional(),
      })
      .optional(),
    // R1-B3 · Abono de la reserva a aplicar en esta habitación (personalizado). Sin valor = proporcional.
    reservationCredit: z.coerce.number().min(0).optional(),
  })
  .refine((v) => v.guestId || v.newGuest, {
    message: 'Debe indicar un huésped existente (guestId) o los datos de uno nuevo (newGuest)',
    path: ['guestId'],
  })
  .refine((v) => v.rateId || (v.customCheckoutAt && v.priceOverride != null), {
    message: 'Indica una tarifa, o (tarifa personalizada) la fecha de salida y el precio',
    path: ['rateId'],
  });

export const checkOutSchema = z.object({
  // Estado al que pasa la habitación tras el check-out.
  roomStatus: z.enum(['CLEANING', 'FREE']).default('CLEANING'),
});

/** Revertir un check-out hecho por accidente (reabre la estadía). Motivo opcional para la bitácora. */
export const revertCheckOutSchema = z.object({
  reason: z.string().max(500).optional().or(z.literal('')),
});

export const changeRoomSchema = z.object({
  destRoomId: z.string().min(1),
  // Cómo debe quedar la habitación de origen: sucia para limpieza o disponible.
  originStatus: z.enum(['CLEANING', 'FREE']).default('CLEANING'),
});

/** Anulación de check-in: define cómo queda la habitación + penalidad/devolución opcionales. */
export const cancelCheckInSchema = z.object({
  // DISPONIBLE = libre; LIMPIEZA = pendiente de limpieza (sin uso); LIMPIEZA_USO = limpieza + penalidad.
  roomOutcome: z.enum(['DISPONIBLE', 'LIMPIEZA', 'LIMPIEZA_USO']),
  reason: z.string().max(500).optional(),
  penaltyAmount: z.coerce.number().min(0).optional(),
  penaltyObservation: z.string().max(500).optional(),
  refundMethod: z.enum(PAYMENT_METHODS).optional(),
});

/** Anulación de una renovación: OCUPADA mantiene la estadía; las demás la finalizan.
 * Se identifica por stayRenewalId (folio/card) o por saleId (Caja/Movimientos). */
export const cancelRenewalSchema = z.object({
  stayRenewalId: z.string().min(1).optional(),
  saleId: z.string().min(1).optional(),
  roomOutcome: z.enum(['OCUPADA', 'DISPONIBLE', 'LIMPIEZA', 'LIMPIEZA_USO']),
  reason: z.string().max(500).optional(),
  penaltyAmount: z.coerce.number().min(0).optional(),
  penaltyObservation: z.string().max(500).optional(),
  refundMethod: z.enum(PAYMENT_METHODS).optional(),
});
export type CancelCheckInDto = z.infer<typeof cancelCheckInSchema>;
export type CancelRenewalDto = z.infer<typeof cancelRenewalSchema>;

export const renewSchema = z.object({
  mode: z.enum(['NIGHTS', 'HOURS']).default('NIGHTS'),
  // Nueva fecha/hora de salida (la elige el calendario o el cálculo de horas).
  newCheckoutAt: z.coerce.date().optional(),
  nights: z.coerce.number().int().min(1).optional(),
  hours: z.coerce.number().int().min(1).optional(),
  // Monto a cobrar por la renovación (libre; el cálculo por noche/hora es solo guía).
  amount: z.coerce.number().min(0),
  // Pagos registrados ahora (pueden ser varios métodos; vacío = pago diferido / deuda).
  // Código de operación OBLIGATORIO para pagos virtuales (red de seguridad; el front lo exige).
  payments: z
    .array(
      z
        .object({
          method: z.enum(PAYMENT_METHODS),
          amount: z.coerce.number().min(0),
          reference: z.string().max(120).optional().or(z.literal('')),
        })
        .refine(hasRequiredReference, { message: PAYMENT_REFERENCE_REQUIRED, path: ['reference'] }),
    )
    .default([]),
  notes: z.string().max(300).optional().or(z.literal('')),
  requestCleaning: z.coerce.boolean().default(false),
});

/** Un pago individual del cobro (método + monto + código de operación si aplica). */
const payEntrySchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    amount: z.coerce.number().positive(),
    reference: z.string().max(120).optional().or(z.literal('')),
  })
  .refine(hasRequiredReference, { message: PAYMENT_REFERENCE_REQUIRED, path: ['reference'] });

/** Cobro del pendiente de una estancia (abona a sus ventas OPEN / adeudo).
 *  Acepta pago MIXTO: `payments[]` con varios métodos. Se conserva la forma legada de un solo
 *  método (`method` + `amount`) por compatibilidad con clientes antiguos.
 *  Código de operación OBLIGATORIO para pagos virtuales (red de seguridad; el front lo exige). */
export const payStaySchema = z
  .object({
    payments: z.array(payEntrySchema).optional(),
    method: z.enum(PAYMENT_METHODS).optional(),
    amount: z.coerce.number().positive().optional(),
    reference: z.string().max(120).optional().or(z.literal('')),
  })
  .refine((v) => (v.payments && v.payments.length > 0) || (!!v.method && v.amount != null), {
    message: 'Indica al menos un pago (payments[] o method + amount).',
    path: ['payments'],
  })
  // La forma legada (un método) conserva su validación de código de operación.
  .refine((v) => !!v.payments?.length || hasRequiredReference({ method: v.method ?? 'CASH', reference: v.reference }), {
    message: PAYMENT_REFERENCE_REQUIRED,
    path: ['reference'],
  });

/** Edición rápida de la estancia (recepción): teléfono, placa y acompañantes. */
export const updateStayDetailsSchema = z.object({
  phone: z.string().max(30).optional(),
  vehiclePlate: z.string().max(20).optional(),
  addGuests: z
    .array(
      z.object({
        documentType: z.enum(['DNI', 'CE', 'PASAPORTE', 'RUC']).default('DNI'),
        documentNumber: z.string().min(3).max(20),
        firstName: z.string().min(1).max(120),
        lastName: z.string().max(120).optional().or(z.literal('')),
        phone: z.string().max(30).optional().or(z.literal('')),
      }),
    )
    .optional(),
  removeGuestIds: z.array(z.string().min(1)).optional(),
});

export type CheckInDto = z.infer<typeof checkInSchema>;
export type CheckOutDto = z.infer<typeof checkOutSchema>;
export type RevertCheckOutDto = z.infer<typeof revertCheckOutSchema>;
export type ChangeRoomDto = z.infer<typeof changeRoomSchema>;
export type RenewDto = z.infer<typeof renewSchema>;
export type PayStayDto = z.infer<typeof payStaySchema>;
export type UpdateStayDetailsDto = z.infer<typeof updateStayDetailsSchema>;
