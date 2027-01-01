/**
 * CATÁLOGO DE EVENTOS DE WHATSAPP.
 *
 * Cada evento tiene un identificador técnico ESTABLE (`key`) aunque se cambie su título visible.
 * - GUEST: mensajes automáticos al huésped (Configuración de Mensajes).
 * - INTERNAL: notificaciones administrativas a números autorizados (Notificaciones Internas).
 * Reserva ≠ check-in: son eventos distintos y nunca comparten plantilla.
 */

export type EventAudience = 'GUEST' | 'INTERNAL';

/** FASE 2 · mensajes diferenciados de reserva (se emiten desde el servidor al concretar cada operación). */
export type ReservationEventKey =
  | 'RESERVATION_TENTATIVE'
  | 'RESERVATION_INSUFFICIENT'
  | 'RESERVATION_CONFIRMED'
  | 'RESERVATION_PAID'
  | 'RESERVATION_RESCHEDULED'
  | 'RESERVATION_CANCELLED'
  | 'RESERVATION_NOSHOW';

export const RESERVATION_EVENT_KEYS: readonly ReservationEventKey[] = [
  'RESERVATION_TENTATIVE', 'RESERVATION_INSUFFICIENT', 'RESERVATION_CONFIRMED', 'RESERVATION_PAID',
  'RESERVATION_RESCHEDULED', 'RESERVATION_CANCELLED', 'RESERVATION_NOSHOW',
];

export type GuestEventKey =
  | ReservationEventKey
  | 'CHECKIN_WELCOME'
  | 'RENEWAL_CONFIRMED'
  | 'ROOM_CHANGE'
  | 'CHECKOUT_REMINDER'
  | 'CHECKOUT_CONFIRMED'
  | 'CHANGE_DELIVERED';

export type InternalEventKey =
  | 'NEW_RENTAL'
  | 'PRODUCT_REQUEST'
  | 'PRODUCT_WRITEOFF'
  | 'FAULT_REPORTED'
  | 'ROOM_MAINTENANCE'
  | 'RENEWAL_NOTICE'
  | 'ROOM_CHANGE_NOTICE'
  | 'CHANGE_PENDING_NOTICE'
  | 'WEB_BOOKING_REQUEST';

/** Fidelización (Club RIZZOS): eventos preparados, SIN disparador conectado (comingSoon). */
export type LoyaltyEventKey =
  | 'LOYALTY_WELCOME'
  | 'LOYALTY_POINTS_RENTAL'
  | 'LOYALTY_POINTS_RENEWAL'
  | 'LOYALTY_POINTS_PRODUCTS'
  | 'LOYALTY_REDEMPTION'
  | 'LOYALTY_TIER_UP'
  | 'LOYALTY_EXPIRING'
  | 'LOYALTY_EXPIRED';

export type EventKey = GuestEventKey | InternalEventKey | LoyaltyEventKey;

/** Categoría visual dentro de los mensajes al huésped. */
export type EventCategory = 'STAY' | 'LOYALTY';

/** Bloques opcionales que el usuario activa/desactiva (solo la bienvenida). */
export const WELCOME_OPTIONS = {
  showStayType: { label: 'Mostrar tipo de estadía', default: true },
  showCheckin: { label: 'Mostrar fecha y hora de ingreso', default: true },
  showAmount: { label: 'Mostrar importe', default: false },
  showPaymentMethod: { label: 'Mostrar método de pago', default: false },
  showWifi: { label: 'Mostrar WiFi', default: true },
  showPendingChange: { label: 'Mostrar vuelto pendiente', default: true },
  showRoomService: { label: 'Mostrar información de Room Service', default: true },
} as const;
export type WelcomeOption = keyof typeof WELCOME_OPTIONS;

export interface EventDef {
  key: EventKey;
  audience: EventAudience;
  title: string;
  description: string;
  /** Variables admitidas por la plantilla (sin llaves). */
  variables: readonly string[];
  template: string;
  /** Valores de ejemplo para la vista previa y el mensaje de prueba. */
  sample: Record<string, string>;
  /** Solo CHECKOUT_REMINDER: minutos de anticipación. */
  minutesBefore?: number;
  /** El evento aún no tiene disparador conectado (se muestra como "próximamente"). */
  comingSoon?: boolean;
  /** Agrupación en la pantalla (por defecto STAY). */
  category?: EventCategory;
}

// ── Variables de fidelización ──
// Se pueden insertar también en las plantillas de estadía. Mientras el programa no esté conectado,
// las líneas que las usan se omiten al enviar (ver stripLoyaltyLines) y solo aparecen en la vista previa.
export const LOYALTY_VAR_PREFIX = 'loyalty_';
const LOYALTY_VARS = [
  'loyalty_points_earned', 'loyalty_balance', 'loyalty_points_redeemed', 'loyalty_tier',
  'loyalty_equivalence', 'loyalty_expiration_date', 'loyalty_expiring_points', 'loyalty_info',
] as const;
const LOYALTY_SAMPLE: Record<string, string> = {
  loyalty_points_earned: '120',
  loyalty_balance: '1,450',
  loyalty_points_redeemed: '500',
  loyalty_tier: 'Plata',
  loyalty_equivalence: 'S/ 14.50',
  loyalty_expiration_date: '31/12/2027',
  loyalty_expiring_points: '300',
  loyalty_info: '⭐ *Club RIZZOS*\nNivel: Plata · Saldo: 1,450 puntos (S/ 14.50)',
};

// ── Variables compartidas ──
const STAY_VARS = [
  'hotel_name', 'guest_name', 'guest_first_name', 'guest_phone', 'guest_document', 'guest_count',
  'room_number', 'room_type', 'stay_type', 'stay_type_info', 'checkin_date', 'checkin_info',
  'checkout_date', 'checkout_readable', 'total_price', 'amount_info', 'payment_method', 'payment_info',
  'payments_detail', 'wifi_info', 'wifi_code', 'wifi_ssid', 'pending_change_info', 'pending_change_amount',
  'room_service_info', 'staff_name', 'discount_info', 'folio_code',
  ...LOYALTY_VARS,
] as const;

const STAY_SAMPLE: Record<string, string> = {
  hotel_name: 'RIZZOS HOSPEDAJE',
  guest_name: 'Juan Pérez García',
  guest_first_name: 'Juan',
  guest_phone: '+51 987 654 321',
  guest_document: 'DNI 45678912',
  guest_count: '2',
  room_number: '204',
  room_type: 'Matrimonial',
  stay_type: 'Pernoctación',
  stay_type_info: '🌙 *PERNOCTACIÓN*',
  checkin_date: '17/12/2026 10:15 p. m.',
  checkin_info: '📅 Ingreso: 17/12/2026 10:15 p. m.',
  checkout_date: '18/12/2026 12:00 p. m.',
  checkout_readable: 'Mañana, 18 de diciembre, a las 12:00 p. m. (mediodía)',
  total_price: '120.00',
  amount_info: '💰 Importe: S/ 120.00',
  payment_method: 'Efectivo + Yape',
  payment_info: '💳 Pago: Efectivo + Yape',
  payments_detail: 'Efectivo S/ 70.00 + Yape S/ 50.00',
  wifi_info: '📶 *WiFi gratuito*\nRed: RIZZOS HOSPEDAJE\nCódigo de acceso: 4F7K-92QX',
  wifi_code: '4F7K-92QX',
  wifi_ssid: 'RIZZOS HOSPEDAJE',
  pending_change_info: '💵 *VUELTO PENDIENTE: S/ 10.00*\nTienes un vuelto pendiente de entrega. Puedes solicitarlo en recepción.',
  pending_change_amount: '10.00',
  room_service_info: '🛎️ *ROOM SERVICE 24 HORAS*\nPara consultas, productos o asistencia, escríbenos por este medio o utiliza el intercomunicador de tu habitación.',
  staff_name: 'María López',
  discount_info: '',
  folio_code: 'FE-00042',
  ...LOYALTY_SAMPLE,
};

// ── Variables de reserva (FASE 2) ──
// guest_name / guest_first_name se conservan por compatibilidad (= responsable de la reserva).
const RESV_VARS = [
  'hotel_name', 'guest_name', 'guest_first_name', 'responsible_name', 'guest_names', 'guest_count', 'reservation_code',
  'checkin_date', 'checkin_time', 'checkin_readable', 'checkout_date', 'checkout_time', 'duration', 'room_type',
  'total_price', 'paid_amount', 'balance_amount', 'minimum_amount', 'missing_amount', 'tolerance_info', 'id_reminder', 'conditions',
] as const;
const RESV_SAMPLE: Record<string, string> = {
  hotel_name: 'RIZZOS HOSPEDAJE',
  guest_name: 'Ana Torres',
  guest_first_name: 'Ana',
  responsible_name: 'Ana Torres',
  guest_names: 'Ana Torres, Luis Ramos',
  guest_count: '2',
  reservation_code: 'R-0042',
  checkin_date: '24/12/2026 3:00 p. m.',
  checkin_time: '3:00 p. m.',
  checkin_readable: 'El jueves 24 de diciembre, a las 3:00 p. m.',
  checkout_date: '25/12/2026 12:00 p. m.',
  checkout_time: '12:00 p. m.',
  duration: '1 noche',
  room_type: 'Doble, Matrimonial',
  total_price: '300.00',
  paid_amount: '105.00',
  balance_amount: '195.00',
  minimum_amount: '105.00',
  missing_amount: '0.00',
  tolerance_info: '⏰ Tolerancia de llegada: 15 min (hasta las 3:15 p. m.)',
  id_reminder: '🪪 Recuerde presentar su documento de identidad al ingresar.',
  conditions: '📋 Condiciones: Cancelación sin penalidad hasta 24 h antes del ingreso.',
};
const REFUND_SAMPLE = '💵 Devolución registrada: S/ 70.00 (pendiente; le avisaremos cuando se realice).\n📌 Retenido según las condiciones de la reserva: S/ 35.00.';

const LOYALTY_BASE_VARS = ['hotel_name', 'guest_name', 'guest_first_name', 'date', ...LOYALTY_VARS] as const;
const LOYALTY_BASE_SAMPLE: Record<string, string> = {
  hotel_name: 'RIZZOS HOSPEDAJE', guest_name: 'Juan Pérez García', guest_first_name: 'Juan', date: '17/12/2026 10:15 p. m.', ...LOYALTY_SAMPLE,
};
const LOYALTY_DESC = ' Preparado: sin disparador conectado, no se envía aunque esté activo.';
const loyaltyEvent = (key: LoyaltyEventKey, title: string, description: string, template: string): EventDef => ({
  key, audience: 'GUEST', category: 'LOYALTY', comingSoon: true, title, description: description + LOYALTY_DESC,
  variables: LOYALTY_BASE_VARS, template, sample: LOYALTY_BASE_SAMPLE,
});

export const EVENT_CATALOG: readonly EventDef[] = [
  // ───────────── Mensajes al huésped ─────────────
  {
    key: 'CHECKIN_WELCOME',
    audience: 'GUEST',
    title: 'Bienvenida por check-in',
    description: 'Se envía al huésped unos segundos después de concretar el check-in (con el pago, el WiFi y el vuelto ya registrados).',
    variables: STAY_VARS,
    template: `¡Hola, {guest_first_name}! 👋

Bienvenido a *{hotel_name}*. Nos alegra tenerte con nosotros.

🛏️ *Habitación:* {room_number}
{stay_type_info}
{checkin_info}
{amount_info}
{payment_info}

🕒 *HORA LÍMITE DE SALIDA*
{checkout_readable}

{wifi_info}

{pending_change_info}

{room_service_info}

¡Disfruta tu estadía! 😊`,
    sample: STAY_SAMPLE,
  },
  {
    key: 'RENEWAL_CONFIRMED',
    audience: 'GUEST',
    title: 'Confirmación de renovación',
    description: 'Se envía al huésped al renovar su estadía, con la nueva hora de salida.',
    variables: [...STAY_VARS, 'renewal_added'],
    template: `¡Hola, {guest_first_name}! 🔄

Tu estadía en la habitación *{room_number}* fue renovada ({renewal_added}).

🕒 *NUEVA HORA LÍMITE DE SALIDA*
{checkout_readable}

{wifi_info}

¡Gracias por seguir con nosotros! 😊`,
    sample: { ...STAY_SAMPLE, renewal_added: '1 noche' },
  },
  {
    key: 'ROOM_CHANGE',
    audience: 'GUEST',
    title: 'Cambio de habitación',
    description: 'Se envía al huésped cuando recepción lo cambia de habitación.',
    variables: [...STAY_VARS, 'previous_room'],
    template: `¡Hola, {guest_first_name}! 🔁

Tu cambio de habitación quedó registrado.

🚪 Antes: {previous_room}
🛏️ *Ahora: {room_number}*

🕒 Hora límite de salida: {checkout_readable}

Cualquier consulta, escríbenos por este medio. 😊`,
    sample: { ...STAY_SAMPLE, previous_room: '203' },
  },
  {
    key: 'CHECKOUT_REMINDER',
    audience: 'GUEST',
    title: 'Recordatorio de salida',
    description: 'Se envía al huésped unos minutos antes de su hora límite de salida.',
    variables: STAY_VARS,
    minutesBefore: 30,
    template: `¡Hola, {guest_first_name}! ⏰

Te recordamos que tu hora límite de salida de la habitación *{room_number}* es:
{checkout_readable}

Si deseas *renovar* tu estadía, escríbenos por este medio o comunícate con recepción.`,
    sample: STAY_SAMPLE,
  },
  {
    key: 'CHECKOUT_CONFIRMED',
    audience: 'GUEST',
    title: 'Confirmación de check-out',
    description: 'Se envía al huésped cuando recepción registra su salida.',
    variables: STAY_VARS,
    template: `¡Gracias por tu visita, {guest_first_name}! 🙏

Registramos tu salida de la habitación *{room_number}*.

Esperamos verte pronto en *{hotel_name}*. ¡Buen viaje! 👋`,
    sample: STAY_SAMPLE,
  },
  {
    key: 'CHANGE_DELIVERED',
    audience: 'GUEST',
    title: 'Entrega de vuelto',
    description: 'Se envía al huésped cuando recepción le entrega un vuelto pendiente.',
    variables: ['hotel_name', 'guest_name', 'guest_first_name', 'room_number', 'change_amount', 'staff_name', 'date'],
    template: `¡Hola, {guest_first_name}! 💵

Te confirmamos la entrega de tu vuelto de *S/ {change_amount}* (habitación {room_number}).

Gracias por tu preferencia. 😊`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', guest_name: 'Juan Pérez García', guest_first_name: 'Juan', room_number: '204', change_amount: '10.00', staff_name: 'María López', date: '17/12/2026 11:40 p. m.' },
  },
  // ───────────── Reservas (FASE 2) — al contacto responsable; nunca es un check-in ─────────────
  {
    key: 'RESERVATION_TENTATIVE',
    audience: 'GUEST',
    title: 'Reserva tentativa',
    description: 'Al registrar una reserva sin abono. Aclara que aún NO está confirmada e indica el adelanto mínimo.',
    variables: RESV_VARS,
    template: `¡Hola, {guest_first_name}! 📝

Registramos tu reserva *{reservation_code}* en *{hotel_name}* como *TENTATIVA*: aún no está confirmada.

🛏️ Habitación: {room_type}
📅 Llegada: {checkin_readable}
📅 Salida: {checkout_date}
⏱️ Duración: {duration}
💰 Total: S/ {total_price}

Para confirmarla, realiza un adelanto mínimo de *S/ {minimum_amount}*. Mientras tanto la habitación no queda garantizada.
{conditions}

Cualquier consulta, escríbenos por este medio. 😊`,
    sample: { ...RESV_SAMPLE, paid_amount: '0.00', balance_amount: '300.00', missing_amount: '105.00' },
  },
  {
    key: 'RESERVATION_INSUFFICIENT',
    audience: 'GUEST',
    title: 'Reserva con abono insuficiente',
    description: 'Cuando la reserva recibe un abono menor al adelanto mínimo: sigue pendiente de confirmación e indica cuánto falta.',
    variables: RESV_VARS,
    template: `¡Hola, {guest_first_name}! 💳

Recibimos tu abono de *S/ {paid_amount}* para la reserva *{reservation_code}* en *{hotel_name}*.

Tu reserva sigue *PENDIENTE DE CONFIRMACIÓN*: el adelanto mínimo es S/ {minimum_amount}.
➡️ Faltan *S/ {missing_amount}* para confirmarla.

🛏️ Habitación: {room_type}
📅 Llegada: {checkin_readable}
💰 Total: S/ {total_price}

Si ya realizaste el pago, envíanos el comprobante por este medio.`,
    sample: { ...RESV_SAMPLE, paid_amount: '50.00', balance_amount: '250.00', missing_amount: '55.00' },
  },
  {
    key: 'RESERVATION_CONFIRMED',
    audience: 'GUEST',
    title: 'Reserva confirmada con anticipo',
    description: 'Cuando la reserva alcanza el adelanto mínimo y queda CONFIRMADA con saldo pendiente (no es un check-in).',
    variables: RESV_VARS,
    template: `¡Hola, {guest_first_name}! ✅

Tu reserva *{reservation_code}* en *{hotel_name}* está *CONFIRMADA*.

👤 Responsable: {responsible_name}
🛏️ Habitación: {room_type}
👥 Huéspedes: {guest_names}
📅 Llegada: {checkin_readable}
📅 Salida: {checkout_date}
⏱️ Duración: {duration}
💰 Total: S/ {total_price}
✅ Abonado: S/ {paid_amount}
⏳ Saldo a pagar al llegar: S/ {balance_amount}
{tolerance_info}

{id_reminder}
{conditions}

¡Te esperamos! 😊`,
    sample: RESV_SAMPLE,
  },
  {
    key: 'RESERVATION_PAID',
    audience: 'GUEST',
    title: 'Reserva confirmada y pagada',
    description: 'Cuando la reserva queda pagada en su totalidad.',
    variables: RESV_VARS,
    template: `¡Hola, {guest_first_name}! 🎉

Tu reserva *{reservation_code}* en *{hotel_name}* está *CONFIRMADA Y PAGADA* en su totalidad (S/ {total_price}).

🛏️ Habitación: {room_type}
👥 Huéspedes: {guest_names}
📅 Llegada: {checkin_readable}
📅 Salida: {checkout_date}
⏱️ Duración: {duration}
{tolerance_info}

{id_reminder}

¡Te esperamos! 😊`,
    sample: { ...RESV_SAMPLE, paid_amount: '300.00', balance_amount: '0.00' },
  },
  {
    key: 'RESERVATION_RESCHEDULED',
    audience: 'GUEST',
    title: 'Reserva reprogramada',
    description: 'Al reprogramar la reserva (con nueva fecha o pendiente de fecha con saldo a favor).',
    variables: [...RESV_VARS, 'previous_checkin', 'reschedule_info'],
    template: `¡Hola, {guest_first_name}! 🔄

Tu reserva *{reservation_code}* en *{hotel_name}* fue *REPROGRAMADA*.

📅 Fecha anterior: {previous_checkin}
📅 Nueva llegada: {checkin_readable}
📅 Salida: {checkout_date}
🛏️ Habitación: {room_type}
💰 Total: S/ {total_price}
✅ Abonado: S/ {paid_amount}
⏳ Saldo: S/ {balance_amount}
{reschedule_info}
{tolerance_info}

Cualquier consulta, escríbenos por este medio. 😊`,
    sample: { ...RESV_SAMPLE, previous_checkin: '20/12/2026 3:00 p. m.', reschedule_info: '' },
  },
  {
    key: 'RESERVATION_CANCELLED',
    audience: 'GUEST',
    title: 'Reserva cancelada',
    description: 'Al registrar la cancelación (total o de algunas habitaciones), con lo devuelto, retenido o pendiente según la gestión.',
    variables: [...RESV_VARS, 'cancellation_info', 'refund_info'],
    template: `Hola, {guest_first_name}.

Te escribimos de *{hotel_name}* sobre tu reserva *{reservation_code}* (llegada {checkin_date}).

❌ {cancellation_info}
{refund_info}
{conditions}

Si deseas hospedarte con nosotros en otra fecha, con gusto te ayudamos a registrar una nueva reserva.`,
    sample: { ...RESV_SAMPLE, cancellation_info: 'Tu reserva quedó cancelada a tu solicitud.', refund_info: REFUND_SAMPLE },
  },
  {
    key: 'RESERVATION_NOSHOW',
    audience: 'GUEST',
    title: 'No show (no se presentó)',
    description: 'Solo cuando recepción registra el No show definitivo (nunca por el aviso de llegada retrasada del tablero).',
    variables: [...RESV_VARS, 'refund_info'],
    template: `Hola, {guest_first_name}.

Te escribimos de *{hotel_name}*. Registramos que no se presentó la llegada de tu reserva *{reservation_code}* programada para el {checkin_date}, por lo que la reserva quedó cerrada como *NO SHOW* según las condiciones de no presentación.
{refund_info}
{conditions}

Cualquier consulta, escríbenos por este medio.`,
    sample: { ...RESV_SAMPLE, refund_info: '📌 Retenido según las condiciones de la reserva: S/ 105.00.', conditions: '📋 Condiciones: El No show retiene el adelanto.' },
  },

  // ───────────── Fidelización (Club RIZZOS) — preparados, sin disparador ─────────────
  loyaltyEvent('LOYALTY_WELCOME', 'Bienvenida al programa', 'Al inscribir al cliente en el Club RIZZOS.', `¡Hola, {guest_first_name}! ⭐

Ya eres parte del *Club RIZZOS* de *{hotel_name}*.
Nivel: *{loyalty_tier}*
Saldo: {loyalty_balance} puntos

Acumula puntos en cada visita y canjéalos por beneficios. 😊`),
  loyaltyEvent('LOYALTY_POINTS_RENTAL', 'Puntos ganados por alquiler', 'Al acumular puntos por un alquiler.', `¡Hola, {guest_first_name}! ⭐

Ganaste *{loyalty_points_earned} puntos* por tu estadía.
Saldo disponible: *{loyalty_balance} puntos* ({loyalty_equivalence})
Nivel: {loyalty_tier}`),
  loyaltyEvent('LOYALTY_POINTS_RENEWAL', 'Puntos ganados por renovación', 'Al acumular puntos por una renovación.', `¡Hola, {guest_first_name}! 🔄⭐

Tu renovación te dio *{loyalty_points_earned} puntos*.
Saldo disponible: *{loyalty_balance} puntos* ({loyalty_equivalence})`),
  loyaltyEvent('LOYALTY_POINTS_PRODUCTS', 'Puntos ganados por productos', 'Al acumular puntos por compras de productos.', `¡Hola, {guest_first_name}! 🛍️⭐

Sumaste *{loyalty_points_earned} puntos* por tu compra.
Saldo disponible: *{loyalty_balance} puntos*`),
  loyaltyEvent('LOYALTY_REDEMPTION', 'Confirmación de canje', 'Al registrar un canje de puntos.', `¡Hola, {guest_first_name}! 🎁

Canjeaste *{loyalty_points_redeemed} puntos*.
Saldo disponible: *{loyalty_balance} puntos* ({loyalty_equivalence})

¡Gracias por ser parte del Club RIZZOS!`),
  loyaltyEvent('LOYALTY_TIER_UP', 'Ascenso de nivel', 'Cuando el cliente sube de nivel.', `¡Felicitaciones, {guest_first_name}! 🏆

Subiste al nivel *{loyalty_tier}* del Club RIZZOS.
Disfruta tus nuevos beneficios en *{hotel_name}*.`),
  loyaltyEvent('LOYALTY_EXPIRING', 'Puntos próximos a vencer', 'Antes de que venzan puntos del cliente.', `¡Hola, {guest_first_name}! ⏳

Tienes *{loyalty_expiring_points} puntos* que vencen el *{loyalty_expiration_date}*.
Saldo disponible: {loyalty_balance} puntos ({loyalty_equivalence})

¡Úsalos en tu próxima visita!`),
  loyaltyEvent('LOYALTY_EXPIRED', 'Puntos vencidos', 'Cuando vencen puntos del cliente.', `Hola, {guest_first_name}.

Venció un lote de *{loyalty_expiring_points} puntos* del Club RIZZOS.
Saldo disponible: {loyalty_balance} puntos`),

  // ───────────── Notificaciones internas ─────────────
  {
    key: 'NEW_RENTAL',
    audience: 'INTERNAL',
    title: 'Nuevo alquiler',
    description: 'Al concretar un check-in (nunca al crear una reserva futura).',
    variables: STAY_VARS,
    template: `🏨 *{hotel_name}*
✅ *NUEVO ALQUILER*

🚪 Habitación: {room_number}
{stay_type_info}
🛏️ Tipo: {room_type}
👤 Huésped: {guest_name}
👥 Ocupantes: {guest_count}
📅 Entrada: {checkin_date}
📅 Salida: {checkout_date}
💰 Importe: S/ {total_price}
💳 Pago: {payments_detail}
{discount_info}
📱 Teléfono: {guest_phone}
👤 Recepcionista: {staff_name}

{pending_change_info}`,
    sample: STAY_SAMPLE,
  },
  {
    key: 'PRODUCT_REQUEST',
    audience: 'INTERNAL',
    title: 'Solicitud de productos',
    description: 'Cuando Recepción solicita productos o Limpieza solicita ropa.',
    variables: ['hotel_name', 'source', 'items_list', 'staff_name', 'date', 'notes'],
    template: `🏨 *{hotel_name}*
📦 *SOLICITUD DE PRODUCTOS*

🏷️ Área: {source}
{items_list}

👤 Solicitó: {staff_name}
📅 {date}
{notes}`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', source: 'Recepción', items_list: '• 12× Agua San Luis 625 ml\n• 6× Coca-Cola 500 ml', staff_name: 'María López', date: '17/12/2026 11:40 p. m.', notes: '📝 Para el turno noche' },
  },
  {
    key: 'PRODUCT_WRITEOFF',
    audience: 'INTERNAL',
    title: 'Baja de productos',
    description: 'Productos dados de baja por vencimiento, pérdida, merma o faltante.',
    variables: ['hotel_name', 'area', 'reason', 'items_list', 'staff_name', 'date', 'notes'],
    template: `🏨 *{hotel_name}*
🗑️ *BAJA DE PRODUCTOS*

🏷️ Área: {area}
⚠️ Motivo: {reason}
{items_list}

👤 Registró: {staff_name}
📅 {date}
{notes}`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', area: 'Recepción', reason: 'Vencido', items_list: '• 3× Galletas Oreo', staff_name: 'María López', date: '17/12/2026 11:40 p. m.', notes: '' },
  },
  {
    key: 'FAULT_REPORTED',
    audience: 'INTERNAL',
    title: 'Reporte de falla',
    description: 'Cuando se reporta una falla en una habitación (no implica que quede en mantenimiento).',
    variables: ['hotel_name', 'room_number', 'fault', 'category', 'severity', 'staff_name', 'date', 'observation', 'status'],
    template: `🏨 *{hotel_name}*
🛠️ *REPORTE DE FALLA*

🚪 Habitación: {room_number}
🔧 Falla: {fault} ({category})
⚠️ Gravedad: {severity}
📌 Estado: {status}
👤 Reportó: {staff_name}
📅 {date}
{observation}`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', room_number: '204', fault: 'Inodoro no descarga', category: 'Baño', severity: 'CRÍTICA', staff_name: 'Rosa Díaz', date: '17/12/2026 11:40 p. m.', observation: '📝 Se escucha fuga de agua', status: 'Abierta' },
  },
  {
    key: 'ROOM_MAINTENANCE',
    audience: 'INTERNAL',
    title: 'Habitación en mantenimiento',
    description: 'Cuando una habitación queda efectivamente bloqueada o en mantenimiento.',
    variables: ['hotel_name', 'room_number', 'reason', 'staff_name', 'date'],
    template: `🏨 *{hotel_name}*
🚧 *HABITACIÓN EN MANTENIMIENTO*

🚪 Habitación: {room_number}
📝 Motivo: {reason}
👤 Usuario: {staff_name}
📅 {date}`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', room_number: '204', reason: 'Falla crítica: Inodoro no descarga', staff_name: 'Rosa Díaz', date: '17/12/2026 11:40 p. m.' },
  },
  {
    key: 'RENEWAL_NOTICE',
    audience: 'INTERNAL',
    title: 'Renovación de estadía',
    description: 'Cuando recepción renueva una estadía.',
    variables: [...STAY_VARS, 'renewal_added'],
    template: `🏨 *{hotel_name}*
🔄 *RENOVACIÓN*

🚪 Habitación: {room_number}
👤 Huésped: {guest_name}
➕ Renovó: {renewal_added}
📅 Nueva salida: {checkout_date}
👤 Recepcionista: {staff_name}`,
    sample: { ...STAY_SAMPLE, renewal_added: '1 noche' },
  },
  {
    key: 'ROOM_CHANGE_NOTICE',
    audience: 'INTERNAL',
    title: 'Cambio de habitación',
    description: 'Cuando recepción cambia a un huésped de habitación.',
    variables: [...STAY_VARS, 'previous_room'],
    template: `🏨 *{hotel_name}*
🔁 *CAMBIO DE HABITACIÓN*

👤 Huésped: {guest_name}
🚪 De {previous_room} → *{room_number}*
👤 Recepcionista: {staff_name}`,
    sample: { ...STAY_SAMPLE, previous_room: '203' },
  },
  {
    key: 'CHANGE_PENDING_NOTICE',
    audience: 'INTERNAL',
    title: 'Vuelto pendiente',
    description: 'Cuando se registra un vuelto pendiente de entrega.',
    variables: ['hotel_name', 'guest_name', 'guest_first_name', 'room_number', 'change_amount', 'staff_name', 'date'],
    template: `🏨 *{hotel_name}*
💵 *VUELTO PENDIENTE*

🚪 Habitación: {room_number}
👤 Huésped: {guest_name}
💰 Monto: S/ {change_amount}
👤 Registró: {staff_name}
📅 {date}`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', guest_name: 'Juan Pérez García', guest_first_name: 'Juan', room_number: '204', change_amount: '10.00', staff_name: 'María López', date: '17/12/2026 11:40 p. m.' },
  },
  {
    key: 'WEB_BOOKING_REQUEST',
    audience: 'INTERNAL',
    title: 'Solicitud de reserva web',
    description: 'Cuando un cliente envía una solicitud de reserva desde la página web (queda tentativa en Reservas).',
    variables: ['hotel_name', 'reservation_code', 'guest_name', 'guest_phone', 'room_type', 'rooms_count', 'checkin_date', 'checkout_date', 'guest_count', 'total_price', 'notes', 'date'],
    template: `🏨 *{hotel_name}*
🌐 *SOLICITUD DE RESERVA WEB*

🔖 Código: {reservation_code}
👤 Cliente: {guest_name}
📱 Celular: {guest_phone}
🛏️ Categoría: {room_type} × {rooms_count}
📅 Llegada: {checkin_date}
📅 Salida: {checkout_date}
👥 Huéspedes: {guest_count}
💰 Total estimado: S/ {total_price}
{notes}

Queda como *tentativa* en Reservas: confirma la disponibilidad y coordina el adelanto.`,
    sample: { hotel_name: 'RIZZOS HOSPEDAJE', reservation_code: 'R-0012', guest_name: 'Ana Torres', guest_phone: '+51 987 654 321', room_type: 'Matrimonial', rooms_count: '1', checkin_date: '10/01/2027 02:00 p. m.', checkout_date: '12/01/2027 12:00 p. m.', guest_count: '2 adultos', total_price: '120.00', notes: '📝 Llegamos en la tarde', date: '31/12/2026 11:40 p. m.' },
  },
];

export const EVENT_BY_KEY: ReadonlyMap<string, EventDef> = new Map(EVENT_CATALOG.map((e) => [e.key, e]));

/**
 * Título y plantilla predeterminados ANTERIORES de RESERVATION_CONFIRMED: si la configuración guardada
 * los conserva sin cambios, se actualizan a los nuevos (los personalizados se respetan).
 */
export const LEGACY_RESERVATION_CONFIRMED = {
  title: 'Confirmación de reserva',
  template: `¡Hola, {guest_first_name}! 📅

Tu reserva *{reservation_code}* en *{hotel_name}* está *CONFIRMADA*.

🛏️ Tipo: {room_type}
👥 Personas: {guest_count}
📅 Llegada: {checkin_date}
📅 Salida: {checkout_date}
💰 Total: S/ {total_price}
✅ Pagado: S/ {paid_amount}
⏳ Saldo: S/ {balance_amount}

Te esperamos. 😊`,
};

export function eventDef(key: string): EventDef | null {
  return EVENT_BY_KEY.get(key) ?? null;
}

/**
 * Quita de la plantilla las líneas que usan variables de fidelización. Se aplica al ENVIAR (real o
 * prueba) mientras la fidelización no esté conectada: así nunca sale «Saldo:  puntos» vacío.
 */
export function stripLoyaltyLines(template: string): string {
  return template.replace(/\r\n/g, '\n').split('\n').filter((l) => !l.includes('{' + LOYALTY_VAR_PREFIX)).join('\n');
}

/** Variables usadas por una plantilla. */
export function templateVariables(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
}

/** Variables de la plantilla que el evento NO admite. */
export function unknownVariables(def: EventDef, template: string): string[] {
  const allowed = new Set(def.variables);
  return templateVariables(template).filter((v) => !allowed.has(v));
}

/**
 * Renderiza una plantilla:
 * - reemplaza {variable} por su valor;
 * - elimina las líneas que quedaron vacías porque su variable no tenía valor (bloques opcionales);
 * - nunca deja una variable sin resolver ni más de una línea en blanco seguida.
 */
export function renderEventTemplate(template: string, vars: Record<string, string>): string {
  const lines = template.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const hadVar = /\{\w+\}/.test(line);
    const rendered = line.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '');
    if (hadVar && !rendered.replace(/[\s:·•\-–—|]+/g, '').length) continue; // línea solo con una variable vacía
    out.push(rendered.replace(/\s+$/, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
