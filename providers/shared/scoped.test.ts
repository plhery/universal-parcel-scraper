// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CARRIER_IDS } from '../../generated/catalog.js';
import type { CarrierResult } from '../../core/result/index.js';
import { SCOPED_WORDINGS, scopedWordingStage } from '../../core/status/scoped.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { classifyEvent, type UniversalSource } from './result.js';
import { universalCarrierHints } from './hints.js';
import { parse17TrackResponse } from '../seventeentrack/adapter.js';
import { withScopedWording } from './scoped.js';
import statuses from '../../carriers/skypostal/statuses.json' with { type: 'json' };
import valmoStatuses from '../../carriers/valmo/statuses.json' with { type: 'json' };

const SOURCES: readonly UniversalSource[] = ['17TRACK', 'Ordertracker', 'Postal Ninja', 'Ship24', 'Track718', 'Track123', 'UPU'];

describe('carrier-scoped wording', () => {
  it('names catalog carriers and universal providers only', () => {
    for (const rule of SCOPED_WORDINGS) {
      expect(CARRIER_IDS as readonly string[]).toContain(rule.carrier);
      for (const provider of rule.providers ?? []) expect(SOURCES).toContain(provider);
      expect(rule.note.length).toBeGreaterThan(0);
    }
  });

  it("reads SkyPostal's hub steps relayed without their codes as its own map reads the codes", () => {
    const own = statuses.entries.filter((entry) => entry.wording && entry.stage);
    const rules = SCOPED_WORDINGS.filter((rule) => rule.carrier === 'skypostal');
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      const entry = own.find((candidate) => candidate.wording.toLowerCase() === rule.wording);
      expect(entry, rule.wording).toBeDefined();
      expect(statusMapAnswer({ carrier: 'skypostal', providerCode: entry!.code, description: entry!.wording })).toEqual({ kind: 'mapped', stage: rule.stage });
      expect(scopedWordingStage(entry!.wording, { carrier: 'skypostal', provider: 'Ship24' })).toBe(rule.stage);
    }
    expect(scopedWordingStage('RECEIVED', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
  });

  it("reads Valmo's steps and hub scans relayed without their codes as its own map reads the codes", () => {
    const rules = SCOPED_WORDINGS.filter((rule) => rule.carrier === 'valmo');
    expect(rules.length).toBe(4);
    for (const entry of valmoStatuses.entries.filter((candidate) => ['ORDER_READY_FOR_PICKUP', 'ORDER_SHIPPED', 'ORDER_REACHED_HUB',
      'ORDER_LEFT_HUB'].includes(candidate.code ?? ''))) {
      expect(scopedWordingStage(entry.wording!, { carrier: 'valmo', provider: 'Ship24' }), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'valmo', providerCode: entry.code ?? null, description: entry.wording! })).toEqual({ kind: 'mapped', stage: entry.stage });
    }
    expect(scopedWordingStage('Reached Example City hub', { carrier: 'valmo', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Left Example hub', { carrier: 'valmo', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Left Example hub', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    expect(scopedWordingStage('Ready for Pickup', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('Ready for Pickup')).toMatchObject({ stage: 'ready_for_pickup' });
    // The whole wording, not a part of it.
    expect(scopedWordingStage('Reached Example hub for return', { carrier: 'valmo', provider: 'Ship24' })).toBeUndefined();
  });

  it("reads GEODIS's round, and leaves the same words of a line from China in transit, as each one's own map does", () => {
    const relayed = (carrier: string) => withScopedWording({ status: 'in_transit', discovered_carrier: carrier,
      events: [{ description: 'Delivery in progress', stage: 'in_transit', stage_source: 'provider_code' }] }, '17TRACK').events![0]!.stage;
    for (const [carrier, stage] of [['geodis', 'out_for_delivery'], ['js-express', 'in_transit'], ['huayutong', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier, providerCode: null, description: 'Delivery in progress' }), carrier).toMatchObject({ stage });
      expect(relayed(carrier), carrier).toBe(stage);
    }
    expect(classifyEvent('Delivery in progress').stage_source).toBe('none');
  });

  it("reads FAR International's line to Britain relayed as its own map reads it", () => {
    const rules = SCOPED_WORDINGS.filter((rule) => rule.carrier === 'far-international');
    expect(rules.length).toBe(6);
    for (const rule of rules) {
      expect(statusMapAnswer({ carrier: 'far-international', providerCode: null, description: rule.wording }), rule.wording).toEqual({ kind: 'mapped', stage: rule.stage });
      expect(scopedWordingStage(rule.wording.toUpperCase(), { carrier: 'far-international', provider: '17TRACK' }), rule.wording).toBe(rule.stage);
    }
    const DUE = 'Your parcel is with one of our drivers for delivery (due between 10:30 - 12:30)';
    expect(scopedWordingStage(DUE, { carrier: 'far-international', provider: '17TRACK' })).toBe('out_for_delivery');
    expect(scopedWordingStage('Delivery to local carrier', { carrier: 'la-poste', provider: '17TRACK' })).toBeUndefined();
  });

  it('reads a word for its carrier only', () => {
    expect(scopedWordingStage('RETURNS', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('failed_attempt');
    expect(scopedWordingStage('  returns ', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('failed_attempt');
    expect(scopedWordingStage('RETURNS', { carrier: 'buffalo-ex', provider: '17TRACK' })).toBe('failed_attempt');
    expect(scopedWordingStage('RETURNS', { carrier: 'buffalo-ex' })).toBe('failed_attempt');
    expect(scopedWordingStage('RETURNS', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    expect(scopedWordingStage('RETURNS', { provider: 'Ship24' })).toBeUndefined();
    // The whole wording, not a part of it.
    expect(scopedWordingStage('RETURNS TO SENDER', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBeUndefined();
    // Elsewhere the bare word keeps the shared reading.
    expect(classifyEvent('RETURNS')).toMatchObject({ stage: 'pending' });
    // The courier's morning departure on the round the parcel comes back from.
    expect(scopedWordingStage('SCAN VEHICLE DEPARTURE', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('out_for_delivery');
    expect(scopedWordingStage('SCAN VEHICLE DEPARTURE', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('SCAN VEHICLE DEPARTURE')).toMatchObject({ stage: 'in_transit' });
    // The courier's trip back at the depot without a delivery, the afternoon after it left.
    expect(scopedWordingStage('RETURNED NOT VERIFIED', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('failed_attempt');
    expect(scopedWordingStage('RETURNED NOT VERIFIED', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('RETURNED NOT VERIFIED')).toMatchObject({ stage: 'pending' });
    // The courier collecting the parcel from BUFFALO's depot, not the sender handing it over.
    expect(scopedWordingStage('COLLECTED', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('in_transit');
    expect(classifyEvent('COLLECTED')).toMatchObject({ stage: 'accepted' });
    // Alibaba.com's order before its warehouse has the packages, then the line's waybill for a package the warehouse
    // holds and the warehouse sending it on, from any provider.
    expect(scopedWordingStage('Order successful, waiting for all packages to arrive at the warehouse', { carrier: 'alibaba-com-logistics', provider: 'Ship24' }))
      .toBe('registered');
    expect(scopedWordingStage('Carrier has returned the waybill', { carrier: 'alibaba-com-logistics', provider: '17TRACK' })).toBe('in_transit');
    expect(scopedWordingStage('The package has been shipped out', { carrier: 'alibaba-com-logistics', provider: 'Ship24' })).toBe('in_transit');
    // The same notices in Chinese, as a provider relays them untranslated.
    expect(scopedWordingStage('下单成功，等待包裹全部到仓', { carrier: 'alibaba-com-logistics', provider: 'Ship24' })).toBe('registered');
    expect(scopedWordingStage('服务商回传面单', { carrier: 'alibaba-com-logistics', provider: 'Ship24' })).toBe('in_transit');
    // Alibaba.com's own status keys and flight rows, as a provider relays them: the first leg to the line's warehouse, the
    // warehouse, the consolidation centre, the mainline leg and the flight.
    for (const [key, stage] of [['HEAD_WAIT_PICKUP', 'registered'], ['HEAD_PICKUP', 'accepted'], ['HEAD_SIGN', 'in_transit'],
      ['CONFIRM', 'in_transit'], ['PAY_ONLINE', 'in_transit'], ['Leave warehouse', 'in_transit'],
      ['CENTER_CHARGE_CONFIRM_SUCCESS', 'in_transit'], ['LINE_DELIVER_MAINLINE_SUCCESS', 'in_transit'], ['航班起飞', 'in_transit'],
      ['航班到达', 'in_transit'], ['揽收异常：经客户同意,更改收派时间', 'registered'],
      ['Pickup exception: the delivery time has been changed with customer approval.', 'registered'],
      ['顺丰速运 已收取快件，您的期待，我们定竭诚守护，不负所托。', 'accepted']]) {
      expect(scopedWordingStage(key!, { carrier: 'alibaba-com-logistics', provider: 'Ship24' }), key).toBe(stage);
    }
    expect(scopedWordingStage('HEAD_SIGN', { carrier: 'aliexpress', provider: 'Ship24' })).toBeUndefined();
    expect(scopedWordingStage('Carrier has returned the waybill', { carrier: 'aliexpress', provider: 'Ship24' })).toBeUndefined();
    expect(scopedWordingStage('The package has been shipped out', { carrier: 'aliexpress', provider: 'Ship24' })).toBeUndefined();
    // StarinTlship's hand-overs, to the airline and to the delivering network.
    for (const words of ['Hong Kong, Leave it to the airline', 'Exampletown 0000 Delivery in progress']) {
      expect(scopedWordingStage(words, { carrier: 'starintlship', provider: '17TRACK' }), words).toBe('in_transit');
    }
    // BUFFALO's own statuses, from any provider: the parcel gone from China, and its depot before the driver takes it.
    for (const provider of ['Ship24', '17TRACK']) {
      expect(scopedWordingStage('International Shipping', { carrier: 'buffalo-ex', provider })).toBe('in_transit');
      expect(scopedWordingStage('Dispatching', { carrier: 'buffalo-ex', provider })).toBe('in_transit');
    }
    expect(scopedWordingStage('Dispatching', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    // The point where Yimi's shipper hands the parcel over, not the recipient's.
    expect(scopedWordingStage('Arrived at the pickup point', { carrier: 'yimi-supply-chain', provider: '17TRACK' })).toBe('accepted');
    expect(scopedWordingStage('Arrived at the pickup point', { carrier: 'la-poste', provider: '17TRACK' })).toBeUndefined();
    expect(classifyEvent('Dispatching')).toMatchObject({ stage: 'pending', stage_source: 'none' });
    // The courier's trip between the cage scan and the delivery.
    expect(scopedWordingStage('In trip', { carrier: 'buffalo-ex', provider: 'Ship24' })).toBe('out_for_delivery');
    expect(scopedWordingStage('In trip', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    // A warehouse's handling of a Poste Italiane parcel, between its receipt and its departure.
    expect(scopedWordingStage('Processing at warehouse', { carrier: 'poste-italiane', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Processing at warehouse', { carrier: 'la-poste', provider: 'Ship24' })).toBeUndefined();
    // Only as Ship24 relays it.
    expect(scopedWordingStage('Processing at warehouse', { carrier: 'poste-italiane', provider: '17TRACK' })).toBeUndefined();
    expect(scopedWordingStage('Processing at warehouse', { carrier: 'poste-italiane' })).toBeUndefined();
    // TopYou's clearance warehouse, after the import release, from every provider that names TopYou.
    for (const provider of ['Ship24', '17TRACK']) {
      expect(scopedWordingStage('Customs clearance warehouse entry', { carrier: 'topyou', provider })).toBe('in_transit');
      expect(scopedWordingStage('Customs clearance warehouse outbound', { carrier: 'topyou', provider })).toBe('in_transit');
    }
    expect(scopedWordingStage('Customs clearance warehouse entry', { carrier: 'jrt', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('Customs clearance warehouse entry')).toMatchObject({ stage: 'customs' });
  });

  it("reads Alibaba.com's Chinese order notice by its rule under 17TRACK's generic transit, not under a specific sub-status", () => {
    const order = (code: string) => withScopedWording({
      tracking_provider: '17TRACK', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      discovered_carrier: 'alibaba-com-logistics', reported_carriers: ['Alibaba.com Logistics'],
      events: [{ time: '2026-03-03T01:39:24.000Z', description: '下单成功，等待包裹全部到仓', stage: 'in_transit', stage_source: 'carrier_map',
        provider_code: code, reporting_carrier: 'Alibaba.com Logistics' }],
    }, '17TRACK');
    expect(order('InTransit_Other').events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'wording:provider' });
    expect(order('InTransit_Other')).toMatchObject({ current_stage: 'registered', current_stage_source: 'wording:provider' });
    expect(order('InTransit_Departure').events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
  });

  it("reads Alibaba.com's first leg as providers relay it, whatever clock, courier or town fills its notices", () => {
    const scope = (provider: string) => ({ carrier: 'alibaba-com-logistics', provider });
    const assigned = "First Mile Pickup: A courier has been assigned to pick up the goods. The courier's name is Sam Example, and "
      + 'contact information is 00000000000';
    for (const provider of ['Ship24', '17TRACK']) {
      expect(scopedWordingStage('Courier information is expected to be provided at 09:15 on 2026-03-03', scope(provider))).toBe('registered');
      expect(scopedWordingStage(assigned, scope(provider))).toBe('registered');
      expect(scopedWordingStage('First Mile Pickup: The package has left the Exampletown City transfer station', scope(provider))).toBe('in_transit');
      expect(scopedWordingStage('First Mile Pickup: Carrier starts delivery', scope(provider))).toBe('in_transit');
    }
    // An ellipsis stands for a run of words, not for none, and the rules are Alibaba.com's.
    expect(scopedWordingStage('First Mile Pickup: The package has left the City transfer station', scope('Ship24'))).toBeUndefined();
    expect(scopedWordingStage('First Mile Pickup: Carrier starts delivery to the buyer', scope('Ship24'))).toBeUndefined();
    expect(scopedWordingStage('First Mile Pickup: The package has left the Exampletown City transfer station', { carrier: 'aliexpress', provider: 'Ship24' }))
      .toBeUndefined();
    expect(classifyEvent('First Mile Pickup: Carrier starts delivery')).toMatchObject({ stage: 'pending', stage_source: 'none' });
    // 17TRACK files the notices under generic transit, which yields to the rules.
    const coded = withScopedWording({
      tracking_provider: '17TRACK', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      discovered_carrier: 'alibaba-com-logistics', reported_carriers: ['Alibaba.com Logistics'],
      events: [
        { time: '2026-03-03T02:41:00.000Z', description: assigned, stage: 'in_transit', stage_source: 'carrier_map', provider_code: 'InTransit_Other',
          reporting_carrier: 'Alibaba.com Logistics' },
        { time: '2026-03-03T01:39:24.000Z', description: 'Courier information is expected to be provided at 09:15 on 2026-03-03', stage: 'in_transit',
          stage_source: 'carrier_map', provider_code: 'InTransit_Other', reporting_carrier: 'Alibaba.com Logistics' },
      ],
    }, '17TRACK');
    expect(coded.events!.map(({ stage, stage_source }) => [stage, stage_source]))
      .toEqual([['registered', 'wording:provider'], ['registered', 'wording:provider']]);
    // Copies without a code, which no shared rule reads: the departure from a transfer station after the arrival there.
    const relayed = withScopedWording({
      tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      discovered_carrier: 'alibaba-com-logistics', reported_carriers: ['Alibaba.com Logistics'],
      events: [
        { time: '2026-03-04T11:20:00.000Z', description: 'First Mile Pickup: The package has left the Exampletown City transfer station', stage: 'pending',
          stage_source: 'none' },
        { time: '2026-03-04T03:05:00.000Z', description: 'First Mile Pickup: The package has arrived at the transfer station of Exampletown City',
          ...classifyEvent('First Mile Pickup: The package has arrived at the transfer station of Exampletown City') },
      ],
    }, 'Ship24');
    expect(relayed.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'wording:provider' });
    expect(relayed).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'wording:provider' });
    // With the last mile's carrier named beside Alibaba.com, a scan that names none can be either's.
    const listed = (reported_carriers: string[]) => withScopedWording({
      tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', discovered_carrier: 'alibaba-com-logistics',
      reported_carriers,
      events: [{ time: '2026-03-04T11:20:00.000Z', description: 'First Mile Pickup: The package has left the Exampletown City transfer station',
        stage: 'pending', stage_source: 'none' }, { time: '2026-03-03T11:20:00.000Z', description: 'Colis pris en charge', stage: 'accepted' }],
    }, 'Ship24').events?.[0]?.stage;
    expect(listed(['Alibaba.com Logistics'])).toBe('in_transit');
    expect(listed(['Alibaba.com Logistics', 'Chronopost'])).toBe('pending');
  });

  it("reads iMile's round that ended before it reached the parcel, relayed without its code, as the delay iMile's own map reads", () => {
    expect(scopedWordingStage('Route not completed', { carrier: 'imile', provider: 'Ship24' })).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'imile', description: 'Route not completed' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A line relaying iMile's leg reads it by its own map.
    expect(scopedWordingStage('Route not completed', { carrier: 'js-express', provider: 'Ship24' })).toBeUndefined();
    const read = withScopedWording({
      tracking_provider: 'Ship24', status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:provider',
      discovered_carrier: 'imile', reported_carriers: ['iMile'],
      events: [
        { time: '2026-03-03T19:14:00.000Z', description: 'Route not completed', stage: 'pending', stage_source: 'none' },
        { time: '2026-03-03T09:16:00.000Z', description: 'Our delivery associate is out for delivery.', stage: 'out_for_delivery', stage_source: 'wording:provider' },
      ],
    }, 'Ship24');
    expect(read.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'wording:provider' });
    expect(read).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'wording:provider' });
  });

  it("reads SpeedX's drop at a parcelshop, relayed without its code, as SpeedX's map reads the code, whatever spot follows", () => {
    for (const description of ['Delivered to PUDO', 'Delivered to PUDO. Position: Front door', 'Delivered to PUDO. Position: receptionist']) {
      expect(scopedWordingStage(description, { carrier: 'speedx', provider: 'Ship24' }), description).toBe('ready_for_pickup');
    }
    // Ship24 files the drop under its delivered dispatch code, which the providers' reading follows.
    expect(classifyEvent('Delivered to PUDO. Position: Front door', 'delivered')).toMatchObject({ stage: 'delivered' });
    expect(scopedWordingStage('Delivered. Position: Front door', { carrier: 'speedx', provider: 'Ship24' })).toBeUndefined();
    const read = withScopedWording({
      tracking_provider: 'Ship24', status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:provider',
      discovered_carrier: 'speedx', reported_carriers: ['SpeedX'],
      events: [
        { time: '2026-12-01T17:47:10.000Z', description: 'Delivered to PUDO. Position: Front door', ...classifyEvent('Delivered to PUDO. Position: Front door', 'delivered') },
        { time: '2026-12-01T15:29:00.000Z', description: 'Out for Delivery', stage: 'out_for_delivery', stage_source: 'wording:provider' },
      ],
    }, 'Ship24');
    expect(read.events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'wording:provider' });
    expect(read).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    // A rule without the flag leaves a provider's own code alone.
    expect(scopedWordingStage('Route not completed', { carrier: 'imile', provider: 'Ship24' }, true)).toBeUndefined();
  });

  it("reads SpeedX's parcelshop scans after the drop, relayed without their codes, as SpeedX's map reads the codes", () => {
    for (const [description, code, stage] of [['Waiting for collection from Parcelshop', '57701', 'ready_for_pickup'],
      ['Self picked up from Parcelshop', '57702', 'delivered'], ['Parcel expired in Parcelshop', '57703', 'exception']] as const) {
      expect(statusMapAnswer({ carrier: 'speedx', providerCode: code, description })).toEqual({ kind: 'mapped', stage });
      for (const provider of ['17TRACK', 'Ship24']) {
        expect(scopedWordingStage(description, { carrier: 'speedx', provider }), `${provider} ${description}`).toBe(stage);
      }
      expect(scopedWordingStage(description, { carrier: 'yodel', provider: 'Ship24' })).toBeUndefined();
    }
    const read = withScopedWording({
      tracking_provider: 'Ship24', status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:provider',
      discovered_carrier: 'speedx', reported_carriers: ['SpeedX'],
      events: [
        { time: '2026-12-09T18:02:00.000Z', description: 'Parcel expired in Parcelshop', ...classifyEvent('Parcel expired in Parcelshop') },
        { time: '2026-12-09T13:10:00.000Z', description: 'Out for Delivery', stage: 'out_for_delivery', stage_source: 'wording:provider' },
      ],
    }, 'Ship24');
    expect(read.events?.[0]).toMatchObject({ stage: 'exception' });
    expect(read).toMatchObject({ current_stage: 'exception' });
  });

  it("reads Correios's route correction, relayed without its code under Ship24's name for Correios, as Correios's map reads it", () => {
    expect(statusMapAnswer({ carrier: 'correios-br', providerCode: 'FC/03', description: 'Objeto em correção de rota' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(scopedWordingStage('Objeto em correção de rota', { carrier: 'correios-br', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Objeto em correção de rota', { carrier: 'ctt', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('Objeto em correção de rota')).toMatchObject({ stage: 'pending', stage_source: 'none' });
    expect(universalCarrierHints(['Correios (Brazil Post)'], 'AA123456785BR')).toMatchObject({ discovered_carrier: 'correios-br' });
    const read = withScopedWording({
      tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      ...universalCarrierHints(['Correios (Brazil Post)'], 'AA123456785BR'),
      events: [
        { time: '2026-03-03T16:31:09.000Z', description: 'Objeto em transferência - por favor aguarde', stage: 'in_transit', stage_source: 'wording:language' },
        { time: '2026-03-03T16:31:09.000Z', description: 'Objeto em correção de rota', stage: 'pending', stage_source: 'none' },
      ],
    }, 'Ship24');
    expect(read.events?.[1]).toMatchObject({ stage: 'in_transit', stage_source: 'wording:provider' });
  });

  it("reads Correios's import authorization, relayed without its code, as Correios's map reads it", () => {
    const wording = 'Análise concluída - importação autorizada';
    expect(statusMapAnswer({ carrier: 'correios-br', providerCode: 'PAR/07', description: wording })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(scopedWordingStage(wording, { carrier: 'correios-br', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage(wording, { carrier: 'ctt', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent(wording)).toMatchObject({ stage: 'pending', stage_source: 'none' });
  });

  it("reads Correios's collection from the sender, relayed without its code, as Correios's map reads it", () => {
    expect(statusMapAnswer({ carrier: 'correios-br', providerCode: 'CO/01', description: 'Objeto coletado' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(scopedWordingStage('Objeto coletado', { carrier: 'correios-br', provider: 'Ship24' })).toBe('accepted');
    // Anjun words the last mile's receipt the same way.
    expect(scopedWordingStage('Objeto coletado', { carrier: 'anjun', provider: 'Ship24' })).toBeUndefined();
  });

  it("reads Loggi's titles as 17TRACK copies them the way Loggi's own map reads its page", () => {
    const titles = [['Entregue', 'Delivered_Other', '07-17'], ['Em rota', 'InTransit_Other', '07-17'], ['Imprevisto na entrega', 'InTransit_Other', '07-16'],
      ['Medido e pesado', 'InTransit_Other', '07-16'], ['Coletado', 'InTransit_Other', '07-15']] as const;
    const number = 'ABCD2EFG';
    const copied = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: { latest_status: { status: 'Delivered' },
      tracking: { providers: [{ provider: { key: 100457, name: 'Loggi Express BR' }, events: titles.map(([description, sub_status, day]) => ({
        time_iso: `2026-${day}T00:00:00-03:00`, time_utc: `2026-${day}T03:00:00Z`, time_raw: { date: `2026-${day}`, time: null, timezone: null },
        description, stage: null, sub_status })) }] } } }] }, number);
    const read = withScopedWording(copied, '17TRACK');
    expect(read.discovered_carrier).toBe('loggi');
    expect(read.events!.map((event) => [event.description, event.stage, event.local_time])).toEqual(titles.map(([wording, , day]) => {
      const own = statusMapAnswer({ carrier: 'loggi', description: wording });
      return [wording, own.kind === 'mapped' ? own.stage : null, `2026-${day}`];
    }));
    // Another carrier's round of the same words stays on the way.
    expect(scopedWordingStage('Em rota', { carrier: 'correios-br', provider: '17TRACK' })).toBeUndefined();
  });

  it("reads PTT's statuses in 17TRACK's English as PTT's map reads the Turkish", () => {
    for (const [wording, stage] of [
      ['PTT in the workplace', 'ready_for_pickup'],
      ['In intrastate transfer', 'in_transit'],
      ['Transfer process', 'in_transit'],
      ['Distribution', 'out_for_delivery'],
      ['Undeliverable, address not found / left a notice', 'failed_attempt'],
    ] as const) {
      expect(scopedWordingStage(wording, { carrier: 'ptt', provider: '17TRACK' }), wording).toBe(stage);
      expect(scopedWordingStage(wording, { carrier: 'yurtici-kargo', provider: '17TRACK' }), wording).toBeUndefined();
    }
    // Elsewhere a bare "Distribution" names no step.
    expect(classifyEvent('Distribution')).toMatchObject({ stage: 'pending', stage_source: 'none' });
  });

  it("reads 4PX's line-haul partner's collection as providers relay it", () => {
    expect(scopedWordingStage('Pickup completed', { carrier: 'four-px', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Shipment picked', { carrier: 'four-px', provider: 'Ship24' })).toBe('in_transit');
    // Another carrier's parcel can be the recipient's to collect.
    expect(scopedWordingStage('Pickup completed', { carrier: 'yanwen', provider: 'Ship24' })).toBeUndefined();
  });

  it("reads the Canadian partner's delivery task on a parcel a provider files under WMYC as JS Express's map reads it", () => {
    expect(scopedWordingStage('TASK ASSIGNED', { carrier: 'wmyc', provider: 'Ship24' })).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'js-express', providerCode: 'OIT', description: 'TASK ASSIGNED' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(scopedWordingStage('Task assigned', { carrier: 'four-px', provider: 'Ship24' })).toBeUndefined();
    // A provider names WMYC beside Yanwen and the partner, so each row names its carrier.
    const read = withScopedWording({
      tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      reported_carriers: ['WMYC', 'Yanwen Logistics', 'eMile'],
      events: [
        { time: '2031-02-14T16:28:20.000Z', description: 'ORDER SORTED', stage: 'in_transit', stage_source: 'wording:language', reporting_carrier: 'WMYC' },
        { time: '2031-02-14T14:43:10.000Z', description: 'TASK ASSIGNED', stage: 'pending', stage_source: 'none', reporting_carrier: 'WMYC' },
      ],
    }, 'Ship24');
    expect(read.events?.[1]).toMatchObject({ stage: 'in_transit', stage_source: 'wording:provider' });
    expect(read.current_stage).toBe('in_transit');
  });

  it("reads CTT Express's depot hold after a failed delivery, relayed without its code, as its map reads the code", () => {
    for (const provider of ['17TRACK', 'Ship24']) {
      expect(scopedWordingStage('Almacenado temporalmente', { carrier: 'ctt-express', provider })).toBe('exception');
    }
    expect(scopedWordingStage('Almacenado temporalmente', { carrier: 'tipsa', provider: '17TRACK' })).toBeUndefined();
  });

  it("reads CTT's refused export, relayed with its state's title and without the code, as its map reads the code", () => {
    const wording = 'Cancelado - A exportação do envio não foi autorizada.';
    expect(scopedWordingStage(wording, { carrier: 'ctt', provider: 'Ship24' })).toBe('exception');
    expect(scopedWordingStage(wording, { carrier: 'ctt-express', provider: 'Ship24' })).toBeUndefined();
    expect(scopedWordingStage('Cancelado', { carrier: 'ctt', provider: 'Ship24' })).toBeUndefined();
  });

  it("reads InPost UK's sentences on a Yodel parcel as providers relay them under Yodel's name", () => {
    expect(scopedWordingStage('Your parcel is at our national hub', { carrier: 'inpost', provider: 'Ship24' })).toBe('in_transit');
    expect(scopedWordingStage('Your parcel is with one of our drivers for delivery', { carrier: 'inpost', provider: 'Ship24' })).toBe('out_for_delivery');
    expect(scopedWordingStage('Your parcel is with one of our drivers for delivery (due between 12:25 - 14:25)', { carrier: 'inpost', provider: 'Ship24' }))
      .toBe('out_for_delivery');
    expect(scopedWordingStage('Your parcel has been collected', { carrier: 'inpost', provider: 'Ship24' })).toBe('delivered');
    // Elsewhere a parcel collected is one a courier took from its sender.
    expect(scopedWordingStage('Your parcel has been collected', { carrier: 'dpd-uk', provider: 'Ship24' })).toBeUndefined();
    expect(classifyEvent('Your parcel has been collected')).toMatchObject({ stage: 'accepted' });
    // The provider names Yodel for these rows; the locker's collection after its notice becomes the headline.
    const read = withScopedWording({ tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', discovered_carrier: 'inpost',
      reported_carriers: ['Yodel'], events: [
        { time: '2026-03-04T10:46:00.000Z', description: 'Your parcel has been collected', stage: 'in_transit', stage_source: 'wording:provider', reporting_carrier: 'Yodel' },
        { time: '2026-03-04T08:14:00.000Z', description: 'Your parcel is ready to collect', stage: 'ready_for_pickup', stage_source: 'wording:language', reporting_carrier: 'Yodel' },
        { time: '2026-03-04T07:00:00.000Z', description: 'Your parcel is with one of our drivers for delivery', stage: 'pending', stage_source: 'none', reporting_carrier: 'Yodel' },
      ] }, 'Ship24');
    expect(read.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'out_for_delivery']);
    expect(read).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  const answer = (overrides: Partial<CarrierResult> = {}): CarrierResult => ({
    tracking_provider: 'Ship24', status: 'pending', current_stage: 'pending', discovered_carrier: 'buffalo-ex',
    reported_carriers: ['Buffalo Logistics'],
    events: [
      { time: '2026-03-03T17:10:00.000Z', description: 'RETURNS', stage: 'pending', stage_source: 'none' },
      { time: '2026-03-03T06:40:00.000Z', description: 'SCAN VEHICLE DEPARTURE', stage: 'in_transit', stage_source: 'wording:language' },
    ],
    ...overrides,
  });

  it('restages the scan and the headline it leads', () => {
    const read = withScopedWording(answer({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language' }), 'Ship24');
    expect(read.events?.[0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'wording:provider' });
    expect(read.events?.[1]).toMatchObject({ stage: 'out_for_delivery', stage_source: 'wording:provider' });
    expect(read).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'wording:provider' });
    // With the departure the newest scan, the headline follows it out for delivery.
    const out = withScopedWording(answer({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:language',
      events: answer().events!.slice(1) }), 'Ship24');
    expect(out).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:provider' });
  });

  it('leaves other carriers, legs and carrier maps alone', () => {
    const untouched = (result: CarrierResult, source: string) => expect(withScopedWording(result, source)).toBe(result);
    untouched(answer({ discovered_carrier: 'la-poste', reported_carriers: ['La Poste'] }), 'Ship24');
    untouched(answer({ discovered_carrier: undefined, reported_carriers: [] }), 'Ship24');
    // Another leg's scan that names its carrier leaves the one that names none unread.
    untouched(answer({ reported_carriers: ['Buffalo Logistics', 'Some Partner'], events: [answer().events![0]!,
      { ...answer().events![1]!, reporting_carrier: 'Some Partner' }] }), 'Ship24');
    untouched(answer({ events: [{ time: '2026-03-03T17:10:00.000Z', description: 'RETURNS', stage: 'returned', stage_source: 'carrier_map' }] }), 'Ship24');
    // A scan that names its own carrier is read by it.
    untouched(answer({ events: [{ time: '2026-03-03T17:10:00.000Z', description: 'RETURNS', stage: 'pending', stage_source: 'none',
      reporting_carrier: 'Universal Postal Union' }] }), 'Ship24');
    const named = withScopedWording(answer({ discovered_carrier: undefined, reported_carriers: [], events: [{ time: '2026-03-03T17:10:00.000Z',
      description: 'RETURNS', stage: 'pending', stage_source: 'none', reporting_carrier: 'Buffalo Logistics' }] }), 'Ship24');
    expect(named.events?.[0]).toMatchObject({ stage: 'failed_attempt', stage_source: 'wording:provider' });
  });
});
