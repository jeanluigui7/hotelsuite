import { prisma } from '../../../config/prisma';
import { EVENTS_KEY } from './wa-events.config';

/** Lecturas para armar los mensajes de eventos (solo lectura; las escrituras van por waRepository). */
export const waEventsRepository = {
  branchName(branchId: string) {
    return prisma.branch.findUnique({ where: { id: branchId }, select: { name: true } });
  },

  userName(id: string | null | undefined) {
    if (!id) return Promise.resolve(null);
    return prisma.user.findUnique({ where: { id }, select: { name: true } });
  },

  stay(stayId: string) {
    return prisma.stay.findUnique({
      where: { id: stayId },
      include: {
        room: { select: { id: true, number: true, roomType: { select: { name: true } } } },
        guest: { select: { id: true, firstName: true, lastName: true, phone: true, documentType: true, documentNumber: true } },
        rate: { select: { label: true, price: true, pernocta: true, durationMinutes: true } },
      },
    });
  },

  /** Pagos de las ventas no anuladas de la estadía. */
  stayPayments(stayId: string) {
    return prisma.payment.findMany({
      where: { sale: { stayId, status: { not: 'CANCELLED' } } },
      select: { method: true, amount: true },
      orderBy: { createdAt: 'asc' },
    });
  },

  /** Saldo de vuelto pendiente (no entregado) de la estadía. */
  async pendingChange(stayId: string): Promise<number> {
    const rows = await prisma.changeCredit.findMany({
      where: { stayId, kind: 'CHANGE', status: 'PENDIENTE' },
      select: { remaining: true },
    });
    return rows.reduce((s, r) => s + Number(r.remaining), 0);
  },

  /** Credencial WiFi efectivamente asignada a la estadía (la vigente). */
  wifiForStay(stayId: string) {
    return prisma.wifiCredential.findFirst({
      where: { assignedStayId: stayId, used: false },
      orderBy: { assignedAt: 'desc' },
      select: { ssid: true, password: true, code: true, voucher: true },
    });
  },

  renewal(id: string) {
    return prisma.stayRenewal.findUnique({ where: { id } });
  },

  changeCredit(id: string) {
    return prisma.changeCredit.findUnique({ where: { id } });
  },

  guest(id: string | null | undefined) {
    if (!id) return Promise.resolve(null);
    return prisma.guest.findUnique({ where: { id }, select: { firstName: true, lastName: true, phone: true } });
  },

  reservation(id: string) {
    return prisma.reservation.findUnique({ where: { id } });
  },

  roomTypeName(id: string) {
    return prisma.roomType.findUnique({ where: { id }, select: { name: true } });
  },

  roomNumber(id: string) {
    return prisma.room.findUnique({ where: { id }, select: { number: true } });
  },

  /** Sucursales con configuración de eventos guardada (para el recordatorio de salida). */
  branchesWithEventsConfig() {
    return prisma.setting.findMany({ where: { key: EVENTS_KEY }, select: { branchId: true, value: true } });
  },

  /** Estadías abiertas cuya salida cae en la ventana (from, to]. */
  staysCheckingOutBetween(branchId: string, from: Date, to: Date) {
    return prisma.stay.findMany({
      where: { branchId, status: 'OPEN', plannedCheckoutAt: { gt: from, lte: to } },
      select: { id: true, plannedCheckoutAt: true },
    });
  },
};
