import { prisma } from '../../config/prisma';
import { NotFoundError } from '../../shared/errors';
import { siteService } from '../web/site.service';
import { webConfigService } from '../web/webconfig.service';

async function getSetting(branchId: string, key: string): Promise<string | null> {
  const s = await prisma.setting.findUnique({ where: { branchId_key: { branchId, key } } });
  return s?.value ?? null;
}

export const publicService = {
  /** Public hotel info for the landing page (only safe fields). */
  async branch(id: string) {
    const branch = await prisma.branch.findUnique({ where: { id } });
    if (!branch || branch.status !== 'active') throw new NotFoundError('Hotel no encontrado');
    return {
      id: branch.id,
      name: branch.name,
      legalName: branch.legalName,
      address: branch.address,
      phone: branch.phone,
      email: branch.email,
      logoUrl: branch.logoUrl,
      currency: branch.currency,
      welcome: await getSetting(id, 'landing.welcome'),
    };
  },

  /** Todo lo que la landing necesita en una sola llamada: hotel, servicios,
   *  tipos (para filtros) y habitaciones individuales con disponibilidad. */
  async landing(id: string) {
    const branch = await prisma.branch.findUnique({ where: { id } });
    if (!branch || branch.status !== 'active') throw new NotFoundError('Hotel no encontrado');

    // WEB · FASE 07: web in maintenance or turned off → only what the notice needs (no catalog, no prices).
    const webState = await webConfigService.publicState(id);
    if (webState.status !== 'ONLINE') {
      return {
        hotel: {
          id: branch.id, name: branch.name, legalName: null, address: null, phone: null, email: null, logoUrl: branch.logoUrl,
          currency: branch.currency, welcome: null, landline: null, mobile: null,
          whatsapp: webState.status === 'MAINTENANCE' ? (branch.whatsappSameAsMobile ? branch.mobile : branch.whatsapp) : null,
          mapsUrl: null, website: null, facebook: null, instagram: null, tiktok: null,
        },
        webState,
        web: { site: null, version: 0, assets: {}, promotions: [], services: null, catalog: null, booking: null },
        services: [],
        roomTypes: [],
        rooms: [],
        counts: { total: 0, available: 0 },
      };
    }

    const roomTypes = await prisma.roomType.findMany({
      where: { branchId: id, status: 'active' },
      include: {
        attributes: { include: { attribute: true } },
        rates: { where: { status: 'active' }, orderBy: { durationMinutes: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
    const typeById = new Map(roomTypes.map((rt) => [rt.id, rt]));

    const rooms = await prisma.room.findMany({
      where: { branchId: id, roomType: { status: 'active' } },
      orderBy: [{ floor: 'asc' }, { number: 'asc' }],
    });

    // Servicios = atributos distintos de los tipos + items de tipo SERVICE.
    // Se deduplica por nombre normalizado (sin distinguir mayúsculas/espacios).
    const serviceMap = new Map<string, { name: string; icon: string | null }>();
    const norm = (s: string): string => s.trim().toLowerCase();
    for (const rt of roomTypes) {
      for (const a of rt.attributes) {
        if (!serviceMap.has(norm(a.attribute.name))) serviceMap.set(norm(a.attribute.name), { name: a.attribute.name, icon: a.attribute.icon });
      }
    }
    // Servicios configurados en el catálogo nuevo (tipo SERVICIO, todos los niveles activos).
    const serviceConcepts = await prisma.serviceConcept.findMany({
      where: { branchId: id, status: 'active', group: { status: 'active', category: { status: 'active', tipo: 'SERVICIO' } } },
      select: { name: true },
    });
    for (const c of serviceConcepts) {
      if (!serviceMap.has(norm(c.name))) serviceMap.set(norm(c.name), { name: c.name, icon: 'pi pi-check-circle' });
    }

    const mapRates = (rtId: string) =>
      (typeById.get(rtId)?.rates ?? []).map((r) => ({ label: r.label, durationMinutes: r.durationMinutes, price: Number(r.price) }));

    const roomsOut = rooms.map((r) => {
      const rt = typeById.get(r.roomTypeId);
      return {
        id: r.id,
        number: r.number,
        floor: r.floor,
        available: r.status === 'FREE',
        typeId: r.roomTypeId,
        typeName: rt?.name ?? '—',
        description: rt?.description ?? null,
        capacity: rt?.capacity ?? 0,
        attributes: (rt?.attributes ?? []).map((a) => ({ name: a.attribute.name, icon: a.attribute.icon })),
        rates: mapRates(r.roomTypeId),
      };
    });

    // WEB · FASE 03: with a published web, the room list comes from the published catalog (only what is
    // sold on the web: published + active in the PMS + not blocked). Without it, the list is the usual one.
    const web = await siteService.publicSite(id);
    // FASE 07: requests paused from Configuración → the page consults by WhatsApp (as with booking off).
    if (webState.bookingPaused) web.booking = null;
    const sold = web.catalog;
    const listed = sold
      ? sold.rooms.map((r) => ({
          id: r.id, number: r.number, floor: r.floor, available: r.available, typeId: r.typeId, typeName: r.typeName,
          description: r.description || null, capacity: r.capacity,
          attributes: r.attributes.map((a) => ({ name: a.name, icon: a.icon })),
          rates: r.rates.map((x) => ({ label: x.label, durationMinutes: x.durationMinutes, price: x.price })),
          name: r.name, featured: r.featured, galleryAssetIds: r.galleryAssetIds,
        }))
      : roomsOut;
    return {
      hotel: {
        id: branch.id,
        name: branch.name,
        legalName: branch.legalName,
        address: branch.address,
        phone: branch.phone,
        email: branch.email,
        logoUrl: branch.logoUrl,
        currency: branch.currency,
        welcome: await getSetting(id, 'landing.welcome'),
        // Datos públicos de contacto y redes (Configuraciones › Hotel), usados por la web publicada.
        landline: branch.landline ?? branch.phone,
        mobile: branch.mobile,
        whatsapp: branch.whatsappSameAsMobile ? branch.mobile : branch.whatsapp,
        mapsUrl: branch.mapsUrl,
        website: branch.website,
        facebook: branch.facebook,
        instagram: branch.instagram,
        tiktok: branch.tiktok,
      },
      webState,
      // WEB · FASE 02: SOLO la configuración publicada (null = nunca se publicó → la página se ve como siempre).
      web,
      services: [...serviceMap.values()],
      roomTypes: sold ? sold.categories.map((c) => ({ id: c.id, name: c.name })) : roomTypes.map((rt) => ({ id: rt.id, name: rt.name })),
      rooms: listed,
      counts: { total: listed.length, available: listed.filter((r) => r.available).length },
    };
  },

  /** Public room catalog (active room types with attributes and rates). */
  async rooms(id: string) {
    const branch = await prisma.branch.findUnique({ where: { id } });
    if (!branch || branch.status !== 'active') throw new NotFoundError('Hotel no encontrado');
    // FASE 07: in maintenance / off the main page shows the notice → this page sends people there too
    // and no catalog or prices are returned.
    const webStatus = (await webConfigService.publicState(id)).status;
    const roomTypes = webStatus !== 'ONLINE' ? [] : await prisma.roomType.findMany({
      where: { branchId: id, status: 'active' },
      include: {
        attributes: { include: { attribute: true } },
        rates: { where: { status: 'active' }, orderBy: { durationMinutes: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
    // With a published web the catalog lives in the main page (#habitaciones); this page redirects there.
    const published = (await siteService.publicSite(id)).site !== null;
    return {
      hotel: { id: branch.id, name: branch.name, currency: branch.currency },
      published,
      webStatus,
      roomTypes: roomTypes.map((rt) => ({
        id: rt.id,
        name: rt.name,
        description: rt.description,
        capacity: rt.capacity,
        basePrice: rt.basePrice,
        attributes: rt.attributes.map((a) => ({ name: a.attribute.name, icon: a.attribute.icon })),
        rates: rt.rates.map((r) => ({ label: r.label, durationMinutes: r.durationMinutes, price: r.price })),
      })),
    };
  },
};
