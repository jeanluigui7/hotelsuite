import { prisma } from '../../config/prisma';

/**
 * Atributos EFECTIVOS de una habitación = heredados de su tipo − desactivados (REMOVE) + propios (ADD).
 * Única fuente de verdad para el tablero, la edición de habitación y el motor de disponibilidad de
 * Reservas. El catálogo sigue siendo RoomAttribute (menú Atributos); aquí no se crean atributos.
 */
export type AttrSource = 'TYPE' | 'ROOM';

export interface EffectiveAttr {
  attributeId: string;
  name: string;
  icon: string | null;
  source: AttrSource;
}

export interface RoomAttrDetail {
  /** Heredados del tipo, con su estado en esta habitación. */
  inherited: Array<{ attributeId: string; name: string; icon: string | null; active: boolean }>;
  /** Propios de la habitación (no están en el tipo). */
  own: Array<{ attributeId: string; name: string; icon: string | null }>;
}

interface RoomRef {
  id: string;
  roomTypeId: string;
}

/** Detalle heredado/propio por habitación (una consulta por tabla, sin N+1). */
export async function loadRoomAttrDetails(rooms: RoomRef[]): Promise<Map<string, RoomAttrDetail>> {
  const out = new Map<string, RoomAttrDetail>();
  if (!rooms.length) return out;
  const typeIds = [...new Set(rooms.map((r) => r.roomTypeId))];
  const [typeAttrs, overrides] = await Promise.all([
    prisma.roomTypeAttribute.findMany({
      where: { roomTypeId: { in: typeIds } },
      select: { roomTypeId: true, attribute: { select: { id: true, name: true, icon: true } } },
    }),
    prisma.roomAttributeOverride.findMany({
      where: { roomId: { in: rooms.map((r) => r.id) } },
      select: { roomId: true, mode: true, attribute: { select: { id: true, name: true, icon: true } } },
    }),
  ]);
  const byType = new Map<string, Array<{ id: string; name: string; icon: string | null }>>();
  for (const t of typeAttrs) {
    const a = byType.get(t.roomTypeId) ?? [];
    a.push(t.attribute);
    byType.set(t.roomTypeId, a);
  }
  const ovByRoom = new Map<string, typeof overrides>();
  for (const o of overrides) {
    const a = ovByRoom.get(o.roomId) ?? [];
    a.push(o);
    ovByRoom.set(o.roomId, a);
  }
  const byName = (x: { name: string }, y: { name: string }): number => x.name.localeCompare(y.name, 'es');
  for (const room of rooms) {
    const typeList = byType.get(room.roomTypeId) ?? [];
    const typeIdsSet = new Set(typeList.map((a) => a.id));
    const ov = ovByRoom.get(room.id) ?? [];
    const removed = new Set(ov.filter((o) => o.mode === 'REMOVE').map((o) => o.attribute.id));
    out.set(room.id, {
      inherited: typeList.map((a) => ({ attributeId: a.id, name: a.name, icon: a.icon, active: !removed.has(a.id) })).sort(byName),
      // Un ADD de un atributo que (luego) pasó a estar en el tipo no se duplica: ya llega heredado.
      own: ov
        .filter((o) => o.mode === 'ADD' && !typeIdsSet.has(o.attribute.id))
        .map((o) => ({ attributeId: o.attribute.id, name: o.attribute.name, icon: o.attribute.icon }))
        .sort(byName),
    });
  }
  return out;
}

/** Lista efectiva (heredados activos + propios). */
export function effectiveOf(d: RoomAttrDetail | undefined): EffectiveAttr[] {
  if (!d) return [];
  return [
    ...d.inherited.filter((a) => a.active).map((a) => ({ attributeId: a.attributeId, name: a.name, icon: a.icon, source: 'TYPE' as const })),
    ...d.own.map((a) => ({ ...a, source: 'ROOM' as const })),
  ];
}

/** Atributos efectivos por habitación. */
export async function loadEffectiveAttributes(rooms: RoomRef[]): Promise<Map<string, EffectiveAttr[]>> {
  const details = await loadRoomAttrDetails(rooms);
  const out = new Map<string, EffectiveAttr[]>();
  for (const r of rooms) out.set(r.id, effectiveOf(details.get(r.id)));
  return out;
}
