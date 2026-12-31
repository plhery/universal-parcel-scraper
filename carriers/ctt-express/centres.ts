/**
 * CTT Express's operations centres in Spain: the agency code each has in the carrier's list, its town, and the three
 * digits its couriers' codes start with, the province and the centre there. The agency codes and names are from
 * https://transfer.cttexpress.com/IT/export/integra/CANALREC.csv. The digits are paired with a centre by public parcels,
 * whose destination town the same list gives to it. The first centre of a province always has a 0, so one that is alone
 * there has it too. Agencies whose name is no town, as an island's or a customer's own, are left out.
 */
const CENTRES: readonly (readonly [agency: string, couriers: string | null, town: string])[] = [
  ['000207', '020', 'Albacete'], ['000301', '030', 'Alicante'], ['000421', '040', 'Almería'], ['000506', '050', 'Ávila'],
  ['000604', '060', 'Mérida'], ['000721', null, 'Ibiza'], ['000720', '070', 'Palma de Mallorca'], ['000818', '080', 'Barcelona'],
  ['008053', '081', 'Sant Boi de Llobregat'], ['000868', null, 'Vilafranca del Penedès'], ['000912', '090', 'Burgos'],
  ['001055', '100', 'Cáceres'], ['001129', '110', 'Cádiz'], ['001130', '111', 'Algeciras'], ['001103', null, 'Algeciras'],
  ['001214', '120', 'Castellón de la Plana'], ['001315', '130', 'Ciudad Real'], ['001306', null, 'Puertollano'],
  ['001423', '140', 'Córdoba'], ['001415', null, 'Villa del Río'], ['001534', '150', 'A Coruña'], ['001522', null, 'Santiago de Compostela'],
  ['001605', '160', 'Cuenca'], ['001721', '170', 'Girona'], ['001834', '180', 'Granada'], ['001820', null, 'Granada'],
  ['001903', '190', 'Guadalajara'], ['002002', '200', 'San Sebastián'], ['002005', null, 'Eibar'], ['002101', '210', 'Huelva'],
  ['002209', '220', 'Huesca'], ['002315', '230', 'Jaén'], ['002412', '240', 'León'], ['002530', '250', 'Lleida'], ['002611', '260', 'Logroño'],
  ['002712', '270', 'Lugo'], ['008280', '280', 'Madrid'], ['008290', '282', 'Villaverde, Madrid'], ['008291', null, 'Coslada'],
  ['002903', '290', 'Málaga'], ['003010', '300', 'Murcia'], ['003029', '301', 'Espinardo, Murcia'], ['003102', '310', 'Pamplona'],
  ['003115', null, 'Tudela'], ['003202', '320', 'Ourense'], ['003405', '340', 'Palencia'], ['003501', null, 'Las Palmas de Gran Canaria'],
  ['003631', null, 'Pontevedra'], ['003633', null, 'Vigo'], ['003708', '370', 'Salamanca'], ['003911', '390', 'Santander'],
  ['004005', '400', 'Segovia'], ['004101', '410', 'Sevilla'], ['004202', '420', 'Soria'], ['004332', '430', 'Tarragona'], ['004304', null, 'Valls'],
  ['004407', '440', 'Teruel'], ['004522', '450', 'Toledo'], ['004521', null, 'Talavera de la Reina'], ['004638', '460', 'Valencia'],
  ['004653', '461', 'Riba-roja de Túria'], ['004707', '470', 'Valladolid'], ['004815', '480', 'Bilbao'], ['004907', '490', 'Benavente'],
  ['005004', '500', 'Zaragoza'], ['000908', '010', 'Vitoria-Gasteiz'], ['001124', null, 'Ceuta'], ['001132', null, 'Melilla'],
];
const AGENCY_TOWNS = new Map(CENTRES.map(([agency, , town]) => [agency, `${town}, ES`]));
const COURIER_TOWNS = new Map(CENTRES.flatMap(([, couriers, town]) => (couriers ? [[couriers, `${town}, ES`] as const] : [])));

/** The town of the agency a shipment starts from, the second of the two its number begins with. */
export const cttExpressOrigin = (number: string): string | undefined => AGENCY_TOWNS.get(number.slice(6, 12));

/** The town of the centre a courier works from, by a code such as "282S0003". */
export const cttExpressCourierTown = (code: string): string | undefined =>
  (/^\d{3}[A-Z]\d{4}$/.test(code) ? COURIER_TOWNS.get(code.slice(0, 3)) : undefined);
