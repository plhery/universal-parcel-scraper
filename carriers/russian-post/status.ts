import { statusWordings } from '../../core/status/english.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The place of a scan: a city the feed gives as a number alone, such as a sorting centre's "63", names none. */
export const russianPostCity = (city: string): string => (/\p{L}/u.test(city) ? city : '');

/** A location stored with such a city, read again without it: "63, Russia" is "Russia". */
export const russianPostPlace = (location: string): string => location.replace(/^[^\p{L},]*\d[^\p{L},]*,\s*(?=\S)/u, '');

/**
 * Operations the page has not shown yet, by the same operation list. Forwarding (type 4), other than to storage, moves the
 * item on; type 5 is a non-delivery, 6 the wait for collection, 7, 15, 16, 17, 18 and 23 the end of an item nobody
 * claimed or that was lost, 14 customs, 22 a missed delivery to the letter box and 31 the carrier's legs.
 */
const LISTED: readonly (readonly [Stage, string])[] = [
  ['registered', '27.0 37.0'],
  ['in_transit', '4.1 4.2 4.4 4.7 4.8 4.9 4.10 4.12 4.13 4.14 4.15 4.16 4.17 4.18 4.19 5.3'],
  ['in_transit', '8.11 8.12 8.22 8.32 8.44 8.49 8.55 8.64 8.70 8.71 8.72 8.73 8.76 8.77 29.0'],
  ['in_transit', '31.1 31.5 31.6 31.7 31.23 31.31 31.40 31.41 31.42 31.43 31.48 31.57 31.59 31.74 32.0 51.6 61.0'],
  // Released, some with their payment due at the hand-over.
  ['in_transit', '14.5 14.6 14.13 14.16 14.26'],
  ['customs', '8.51 14.3 14.7 14.8 14.10 14.11 14.12 14.15 14.18 14.19 14.21 14.24 19.0 40.1 40.2'],
  // With the courier, for a locker or a pickup point too.
  ['out_for_delivery', '8.68 8.69'],
  // At a parcel locker, a pickup centre or the office, the notices of the term's last days included.
  ['ready_for_pickup', '6.1 6.2 6.3 6.4 6.5 8.9 8.10 8.14 8.23 8.27 8.28 8.33 8.35 8.42 8.43 8.56 8.57 8.58 8.59 8.60 8.74'],
  // Nor could the courier leave it in a locker (type 50) or at a pickup point (51).
  ['failed_attempt', '22.1 22.2 22.3 22.4 22.6 22.7 22.8 22.9 50.1 50.2 50.3 50.4 50.5 50.6 50.7 50.8 51.1 51.2 51.3 51.4 57.0'],
  // An address in doubt, a term that ended, an item missing, examined or stopped, or a hand-over or a release refused.
  ['exception', '4.6 4.11 5.1 5.2 5.8 7.1 7.2 7.3 7.4 8.21 8.29 8.40 8.41 8.47 8.53 8.65 14.4 14.9 14.14 14.17 14.20 14.22 14.23 14.25'],
  ['exception', '15.0 16.0 17.0 18.0 22.5 23.0 23.2 38.4 38.13 40.3 46.0 51.5 1027.1 1027.2 1027.3 1027.4'],
  // Handed back to its sender, or to the client who sent it.
  ['returned', '2.16 2.20 2.22 2.24 2.28 2.29 2.30 2.31 62.0'],
];

/**
 * The attributes of a missed delivery (type 12) and of the second one (42), by stage: a round that found nobody or no
 * such address; one put off as the addressee asked, or missent; one that ends in a refusal, a loss, damage, a payment or
 * papers missing, or the term over.
 */
const MISSED: readonly (readonly [Stage, string])[] = [
  ['failed_attempt', '1 3 4 5 7 8 9 10 11 16 17 18 21 22 27 30'],
  ['in_transit', '2 25 29'],
  ['exception', '6 12 13 14 15 19 20 23 24 26 28'],
];

const CODES: ReadonlyMap<string, Stage> = new Map([
  ...LISTED.flatMap(([stage, codes]) => codes.split(' ').map(code => [code, stage] as const)),
  ...MISSED.flatMap(([stage, attributes]) => attributes.split(' ').flatMap(attribute => [[`12.${attribute}`, stage], [`42.${attribute}`, stage]] as const)),
  ['28.0', 'registered'],
  // "Direct mail is registered", between the acceptance and the first sorting in the same minute.
  ['20.0', 'in_transit'],
  ['8.0', 'in_transit'], ['8.1', 'in_transit'], ['8.2', 'ready_for_pickup'], ['8.3', 'in_transit'],
  ['8.4', 'in_transit'], ['8.18', 'out_for_delivery'], ['8.20', 'in_transit'], ['4.5', 'exception'],
  // Forwarding ("Досылка почты") of an item mis-sent to another office ("Засылка"), on to the addressee's own office.
  ['4.3', 'in_transit'],
  // Handed to a courier for delivery ("Передано курьеру"), as 8.18 is to the postman.
  ['8.15', 'out_for_delivery'],
  // Processing under an attribute the operation list does not name, which the page labels "Sorting" as it does 8.0:
  // written before the item's acceptance (1.1), so read with it rather than as transit the acceptance would undo.
  ['8.83', 'accepted'],
  // International exchange, by the operation list of the open-source lapaygroup/RussianPost client: the
  // exchange office where customs clears the item, transit, arrival in Russia, import and export, customs,
  // and the hand-over to the carrier abroad and the destination's post. Import without an attribute (9.0) is
  // the destination's office of exchange receiving an item Russian Post sent abroad.
  ['8.5', 'customs'], ['8.6', 'in_transit'], ['8.7', 'in_transit'], ['8.8', 'in_transit'], ['8.13', 'in_transit'],
  ['9.0', 'in_transit'], ['9.1', 'in_transit'], ['9.2', 'in_transit'], ['10.0', 'in_transit'], ['11.0', 'customs'], ['14.0', 'customs'],
  ['14.1', 'in_transit'],
  ['33.1', 'in_transit'], ['33.2', 'in_transit'], ['33.3', 'in_transit'],
  // The carrier's legs abroad after the release from Russia: on the way (31.14 and 31.24, "Transportation") and the
  // arrival in the destination country (31.21), before the hand-over to its post.
  ['31.14', 'in_transit'], ['31.21', 'in_transit'], ['31.24', 'in_transit'],
  // Hybrid mail, a letter sent in digital form and printed at a hybrid mail centre (ЦГП): forwarded to the centre
  // (8.17), received there (8.30) and leaving it (8.31).
  ['8.17', 'in_transit'], ['8.30', 'in_transit'], ['8.31', 'in_transit'],
  // A hand-over to the sender, at the counter, through a parcel locker, by the postman or by courier, ends a return.
  ['2.2', 'returned'], ['2.4', 'returned'], ['2.7', 'returned'], ['2.9', 'returned'],
]);
// 2.0 is the hand-over with no attribute, worded "Delivered"; 2.1 is the one to the addressee, and the others the ones by
// postman, courier or robot, through a locker or against a code. 2.34, which the operation list does not name, is worded
// "Delivered" too. Type 21 is a delivery to the letter box, by hand or at a reception.
const DELIVERY = new Set(['2.0', '2.1', '2.3', '2.6', '2.8', '2.10', '2.11', '2.12', '2.13', '2.15', '2.17', '2.18', '2.19', '2.21', '2.23', '2.25', '2.26', '2.27',
  '2.32', '2.34', '21.1', '21.2', '21.3']);
// Operations that move nothing, so each keeps the stage of the scan before it: the office allowing the hand-over
// ("Вручение разрешено"), which the English feed leaves in Russian, before the item's arrival for collection or its
// round; and the notice to the addressee sent and delivered ("Направлено извещение", "Доставлено извещение"), at the
// office holding the item for collection, minutes before the hand-over.
const NEUTRAL: ReadonlyMap<string, string> = new Map([
  ['8.52', 'The office allowing the hand-over, not a movement: it keeps the stage of the scan before it.'],
  ['8.24', 'The notice to the addressee sent, not a movement: it keeps the stage of the scan before it.'],
  ['8.25', 'The notice to the addressee delivered, not a movement: it keeps the stage of the scan before it.'],
  ['43.0', 'The office allowing the hand-over, not a movement: it keeps the stage of the scan before it.'],
  ...['8.19', '8.48', '8.62'].map(code => [code, 'The item put in its place at the office, not a movement: it keeps the stage of the scan before it.'] as const),
  ...['8.36', '8.37', '8.38', '8.61', '8.66', '8.67'].map(code => [code, 'A request about the return, the storage term or the hand-over, not a movement: it keeps the stage of the scan before it.'] as const),
  ...['35.1', '35.2', '35.3', '35.4', '35.5', '35.6', '35.7', '35.8', '35.9'].map(code => [code, 'No courier will bring the item, not a movement: it keeps the stage of the scan before it.'] as const),
  ['44.7', 'A barcode the acceptance had scanned already, not a movement: it keeps the stage of the scan before it.'],
  ...['53.1', '53.2', '53.3', '54.1', '54.2', '55.1', '55.2', '55.3', '55.4', '55.5', '55.6'].map(code => [code,
    'A delivery slot booked, moved or given up, not a movement: it keeps the stage of the scan before it.'] as const),
  ...['26.1', '26.2'].map(code => [code, 'The operation before it cancelled, without saying where the item is: it keeps the stage of the scan before it.'] as const),
]);

// 8.2, "Прибыло в место вручения", is the arrival at the place of delivery. For an item a courier brings, the page
// labels it "Delivered to the courier", before "Awaiting courier delivery": nobody collects it there.
const FOR_THE_COURIER = /^delivered to the courier$/i;

/** Whether an operation is no movement and keeps the stage of the scan before it. */
export const russianPostKeepsStage = (code: string): boolean => NEUTRAL.has(code);

/**
 * An operation of type 1 is the acceptance ("Прием"), whatever its attribute: single, batch, simplified
 * prepaid (1.8) or on a forwarder's order, by the lapaygroup/RussianPost operation list. One of type 24,
 * "Продление срока выпуска таможней", is customs holding the item longer, in Russia or abroad ("Retained
 * by customs in China"), whatever its attribute. One of type 44, "Отказ в приеме", is the post refusing to
 * take the item from its sender, for a reason its attribute gives.
 */
const codeStage = (code: string, wording = ''): Stage | undefined =>
  code === '8.2' && FOR_THE_COURIER.test(wording) ? 'in_transit' : code.startsWith('3.') ? 'exception' : code.startsWith('1.') ? 'accepted' : code.startsWith('24.') ? 'customs'
    : code.startsWith('44.') && !NEUTRAL.has(code) ? 'exception' : CODES.get(code);

/** A return operation starts the return leg; a later delivery completes that leg. */
export function russianPostStage(code: string, wording: string, returnLeg = false): ClassifiedWording | null {
  if (DELIVERY.has(code)) return { stage: returnLeg ? 'returned' : 'delivered', source: 'carrier_map' };
  if (NEUTRAL.has(code)) return null;
  const stage = codeStage(code, wording);
  if (stage) return { stage, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => codeStage(code ?? '', wording),
  gaps: [...[...DELIVERY].map(code => ({ code, note: 'Delivery completes the forward or return leg; the adapter reads it with the preceding return operation.' })),
    ...[...NEUTRAL].map(([code, note]) => ({ code, note }))],
};

// The English feed gives some acceptance attributes' labels in Russian. Their entries give the English shown instead.
const WORDINGS = statusWordings(statuses.entries);

/** The English shown for a label the English feed gives in Russian, or undefined. */
export const russianPostEnglish = (wording: string): string | undefined => WORDINGS.english(normalizeStatusWording(wording));

/** An operation's words, compared with "ё" and "е" alike, as Russian writes them. */
const operationWords = (value: string): string => normalizeStatusWording(value).replaceAll('ё', 'е');

// The operations by name, for a feed that relays them without their codes, as AliExpress's does. The numbers and the
// names are the operation list's.
const OPERATIONS: ReadonlyMap<string, string> = new Map(([
  ['1', 'Прием'], ['2', 'Вручение'], ['3', 'Возврат'], ['4', 'Досылка почты'], ['5', 'Невручение'], ['6', 'Хранение'], ['7', 'Временное хранение'],
  ['8', 'Обработка'], ['9', 'Импорт международной почты'], ['10', 'Экспорт международной почты'], ['11', 'Прием на таможню'],
  ['12', 'Неудачная попытка вручения'], ['14', 'Таможенное оформление'], ['15', 'Передача на временное хранение'], ['16', 'Уничтожение'],
  ['18', 'Регистрация утраты'], ['21', 'Доставка'], ['22', 'Недоставка'], ['24', 'Продление срока выпуска таможней'], ['28', 'Присвоение идентификатора'],
  ['31', 'Обработка перевозчиком'], ['35', 'Отказ в курьерской доставке'], ['38', 'Задержка для уточнений у отправителя'], ['39', 'Таможенное декларирование'],
  ['40', 'Таможенный контроль'], ['42', 'Вторая неудачная попытка вручения'], ['43', 'Вручение разрешено'], ['44', 'Отказ в приеме'],
  ['50', 'Неудачная доставка в АПС'], ['51', 'Неудачная доставка в ПВЗ'],
] as const).map(([type, name]) => [operationWords(name), type]));

// The attributes' words, by operation: the recorded Russian labels, and those of the operation list for the
// attributes the page words in English.
const ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ...statuses.entries.flatMap((entry) => 'code' in entry && 'language' in entry && entry.language === 'ru' ? [[entry.code, entry.wording] as const] : []),
  ['2.1', 'Вручение адресату'], ['2.2', 'Вручение отправителю'], ['2.4', 'Выдано отправителю через почтомат'], ['2.6', 'Адресату почтальоном'],
  ['2.7', 'Отправителю почтальоном'], ['2.9', 'Отправителю курьером'], ['4.3', 'Засылка'], ['4.5', 'Передача на временное хранение'],
  ['8.0', 'Сортировка'], ['8.1', 'Покинуло место приёма'], ['8.2', 'Прибыло в место вручения'], ['8.3', 'Прибыло в сортировочный центр'],
  ['8.4', 'Покинуло сортировочный центр'], ['8.5', 'Прибыло в место международного обмена'], ['8.15', 'Передано курьеру'], ['8.18', 'Передано почтальону'],
  ['8.20', 'Покинуло место возврата/досылки'], ['8.24', 'Направлено извещение'], ['8.25', 'Доставлено извещение'],
  ['39.7', 'Данные от торговой площадки получены'],
].map(([code = '', label = '']) => [`${code.split('.')[0]}|${operationWords(label)}`, code]));

/**
 * The code of an operation relayed by its name, with its attribute after a comma: "Обработка,Прибыло в место вручения"
 * is 8.2 and "Прием" alone 1.0. An attribute that is not recorded keeps its operation's number, "3.?": some
 * operations have one stage whatever their attribute. Undefined for any other wording.
 */
export function russianPostOperation(wording: string): string | undefined {
  const [, name = '', attribute = ''] = /^([^,]+)(?:,\s*(.*))?$/su.exec(operationWords(wording)) ?? [];
  const type = OPERATIONS.get(name.trim());
  return type && (attribute ? ATTRIBUTES.get(`${type}|${attribute}`) ?? `${type}.?` : `${type}.0`);
}
