import type { CarrierId } from '../../generated/catalog.js';

/**
 * Carriers whose `sender_name` is a firm's: freight carriers, deliverers that work for shops, and readers of a field
 * that is the shop's own, as La Poste's merchant and Hermes's company are, or that leave a private sender's name out,
 * as Evri's and DPD UK's do, or get it masked, as HepsiJet's does.
 */
const FIRMS_SEND: ReadonlySet<CarrierId> = new Set<CarrierId>([
  'airmee', 'amazon-in', 'amazon-shipping', 'ampm', 'anc-delivers', 'atc-express', 'atc-logistical', 'averitt',
  'best-overnite-express', 'big-smart', 'blitznow', 'bluegrace-logistics', 'bob-go', 'bovo', 'budbee',
  'c-chez-vous', 'carrybee', 'cbl-logistica', 'celeritas', 'central-transport', 'chronodiali', 'ciblex', 'citymail',
  'cj-packet', 'closer-logistics', 'colisweb', 'collicare', 'concept-freight', 'dachser', 'danx',
  'datian-logistics', 'daylight-transport', 'dedicated-delivery-professionals', 'deliveright', 'dhl-ecommerce',
  'diakinisis', 'doordash', 'dpd-uk', 'dragonfly-au', 'dragonfly-nl', 'dropp', 'e-cargo', 'ecms-express',
  'ecourier', 'efs-asia', 'evri-uk', 'fedex-international-connect', 'fleetex', 'fm-transportes', 'followmont',
  'freja', 'gaash', 'geodis', 'golilla', 'gta-airskip', 'helthjem', 'heppner', 'hepsijet', 'hermes', 'hermes-de',
  'hi-trans', 'iflow', 'intelcom', 'istore-isend', 'jitsu', 'jts-express', 'khazenly', 'king-solutions',
  'kwick-box', 'l-post', 'la-poste', 'labaih', 'lightning-express', 'logistiq', 'm24-logistics', 'maersk-ecommerce',
  'mailamericas', 'melhor-envio', 'moova', 'mylerz', 'navex', 'nova-global', 'numark-transportation', 'oak-harbor',
  'obibox', 'oocl', 'orian', 'paack', 'paket-cl', 'pargo', 'passport', 'peninsula-truck-lines', 'pilot-freight', 'postex',
  'precision-deliveries', 'relaytech', 'rhenus-de', 'rivigo', 'rl-carriers', 'rxo', 'ryder-last-mile', 'saia',
  'schoeni', 'shaq-express', 'shipblu', 'shiprocket', 'slgtrax', 'spaceship', 'speedx', 'starlinks-global',
  'steadfast', 'stwles', 'sway', 'tcxfx', 'tiui', 'topdelivery', 'total-express', 'trans-express-lk',
  'trans-o-flex', 'transmission', 'trunkrs', 'trusk', 'uniuni', 'upaya', 'veho', 'veloces', 'veoy', 'ward-trucking',
  'wcs-distribution', 'whiz-delivery', 'yongma-logis',
]);

/**
 * Whether the `sender_name` this carrier gives can be a private person's, as at a post, a bus company or a network of
 * parcel shops, where people send to people. A carrier nobody has judged counts as one of those. Ask it for the
 * carrier whose answer named the sender, not for the one that delivers the parcel.
 */
export function senderMayBePrivate(carrierId: string): boolean {
  return !FIRMS_SEND.has(carrierId as CarrierId);
}
