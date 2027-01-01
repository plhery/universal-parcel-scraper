import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { sameInstantIdentityPolicy } from '../../app.js';

describe('same-instant identity policies', () => {
  it('matches an India Post scan restated at the same second and office under another code, and lets a scan abroad take its own offset', () => {
    const policy = sameInstantIdentityPolicy('india-post', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'india-post', storedSources: ['india-post'], requireProviderCode: false, matchEachScan: true,
      relabelledFrom: 'Asia/Kolkata', matchWallClock: true,
    });
    const scan = (description: string, providerCode: string, location = 'Sample GPO 400001') => ({ stage: 'in_transit', description, providerCode, location });
    expect(policy?.matches?.(scan('Bag Closed', 'BagOpened'), scan('Item bagged', 'ItemBagged'))).toBe(true);
    expect(policy?.matches?.(scan('Bag Dispatched', 'BagDispatched'), scan('Item Dispatched', 'ItemDispatched', 'Sample NSH 400001'))).toBe(false);
    // A location stored with "Office - " before a name or a UPU code, as the adapter writes it now.
    const arrived = (location: string) => scan('Arrived at sorting Centre', 'MailArrived', location);
    expect(policy?.matches?.(arrived('Example Mail Centre'), arrived('Office - Example Mail Centre'))).toBe(true);
    expect(policy?.matches?.(arrived(''), arrived('Office - DEFRAA'))).toBe(true);
    expect(policy?.matches?.(arrived('400001'), arrived('Office - INBOMB 400001'))).toBe(true);
    expect(policy?.matches?.(arrived('Example Mail Centre'), arrived('Office - Other Mail Centre'))).toBe(false);
    expect(policy?.matches?.(arrived('400001'), arrived('Office - DEFRAA 400001'))).toBe(false);
    // An office named in five or six letters keeps its name; a bare code was once kept as one.
    expect(policy?.matches?.(arrived('KANPUR 208001'), arrived('Office - KANPUR 208001'))).toBe(true);
    expect(policy?.matches?.(arrived('RODGAU'), arrived('Office - RODGAU'))).toBe(true);
    expect(policy?.matches?.(arrived('600001'), arrived('INMAAB 600001'))).toBe(true);
    expect(policy?.matches?.(arrived('KANPUR 208001'), arrived('208001'))).toBe(false);
    expect(policy?.matches?.(arrived(''), arrived('Office - KANPUR 208001'))).toBe(false);
    // A bag's arrival in prose, without the flight remark that places its coded twin, is that arrival.
    const unloaded = (location: string) => scan('Bag unloaded at destination Airport', 'BagUnloaded', location);
    const landed = (location: string) => scan('Flight XX0000 arrived: AAA → BBB', 'MailArrived', location);
    expect(policy?.matches?.(landed('Example Airport, AE'), unloaded(''))).toBe(true);
    expect(policy?.matches?.(unloaded(''), landed('Example Airport, AE'))).toBe(true);
    expect(policy?.matches?.(unloaded('Other Airport, QA'), landed('Example Airport, AE'))).toBe(false);
    expect(policy?.matches?.(unloaded(''), scan('Item received', 'ItemReceived', 'Example Airport, AE'))).toBe(false);
    // Older app versions match by the instant and code alone, so they get no policy.
    expect(sameInstantIdentityPolicy('india-post')).toBeUndefined();
  });

  it('matches a Delhivery freight milestone relabelled at its date, a scan in the same words and place, and a placed scan over a placeless row of its stage', () => {
    const policy = sameInstantIdentityPolicy('delhivery', { supportsScanMatching: true });
    expect(policy).toMatchObject({ sourceCarrierId: 'delhivery', storedSources: ['delhivery'], matchEachScan: true, matchWallClock: true });
    const scan = (description: string, location = '') => ({ stage: 'in_transit', description, providerCode: '', location });
    expect(policy?.matches?.(scan('Undelivered'), scan('On the Way'))).toBe(true);
    expect(policy?.matches?.(scan('Shipment Received at Facility', 'Sample City'), scan('shipment received at  facility', 'Sample City'))).toBe(true);
    expect(policy?.matches?.(scan('Out for Delivery', 'Sample City'), scan('Shipment Received at Facility', 'Sample City'))).toBe(false);
    expect(policy?.matches?.(scan('Undelivered'), scan('On the Way', 'Sample City'))).toBe(false);
    expect(policy?.matches?.(scan(''), scan('On the Way'))).toBe(false);
    // A status token stored placeless is restated in its latest scan's words and place, of the same stage.
    expect(policy?.matches?.(scan('In Transit', 'Sample City'), scan('IN_TRANSIT'))).toBe(true);
    expect(policy?.matches?.({ ...scan('Dispatched', 'Sample City'), stage: 'out_for_delivery' }, scan('IN_TRANSIT'))).toBe(false);
    expect(sameInstantIdentityPolicy('delhivery')).toBeUndefined();
  });

  // A carrier giving wall clocks in no stated zone also matches a scan a better deduced zone re-dates. Royal Mail's
  // tracker answers for Parcelforce too, so either brand's rows are the same parcel's scans.
  it.each([
    ['ctt', 'UTC', { matchWallClock: true }],
    ['canada-post', 'Etc/GMT+5', { matchWallClock: true }],
    ['royal-mail', 'Europe/London', { matchWallClock: true, storedSources: ['royal-mail', 'parcelforce'] }],
    ['parcelforce', 'Europe/London', { storedSources: ['parcelforce', 'royal-mail'] }],
    ['la-poste', 'Europe/Paris', {}],
    ['correios-br', 'America/Sao_Paulo', { matchWallClock: true }],
    ['posta-slovenije', 'Europe/Ljubljana', { matchWallClock: true }],
    ['nova-poshta', 'Europe/Kyiv', {}],
  ])('requires %s scans to retain their provider code, and lets a scan take its own offset', (source, zone, extra) => {
    expect(sameInstantIdentityPolicy(source)).toEqual({
      sourceCarrierId: source, storedSources: [source], requireProviderCode: true, relabelledFrom: zone, ...extra,
    });
  });

  // The stored instant, read in the policy's zone, shows the wall clock the scan now carries.
  it.each([
    ['ctt', '2026-08-04T13:29:00Z', '2026-08-04T13:29:00+02:00'],
    ['canada-post', '2026-03-10T19:00:00-05:00', '2026-03-10T19:00:00+09:00'],
    ['canada-post', '2026-07-10T19:00:00-05:00', '2026-07-10T19:00:00-04:00'],
    ['nz-post', '2026-08-14T00:47:00Z', '2026-08-14T12:47:00+08:00'],
    ['nz-post', '2026-01-14T00:47:00Z', '2026-01-14T13:47:00+08:00'],
    ['swiss-post', '2026-08-09T14:30:00+02:00', '2026-08-09T14:30:00+08:00'],
    ['swiss-post', '2026-01-09T14:30:00+01:00', '2026-01-09T14:30:00-06:00'],
    ['royal-mail', '2026-10-10T20:51:00Z', '2026-10-10T21:51:00+02:00'],
    ['royal-mail', '2026-01-10T21:51:00Z', '2026-01-10T21:51:00+01:00'],
    ['parcelforce', '2026-10-20T21:54:00Z', '2026-10-20T22:54:00+02:00'],
    ['la-poste', '2026-07-05T20:25:00+02:00', '2026-07-05T20:25:00+03:00'],
    ['la-poste', '2026-01-05T14:45:00+01:00', '2026-01-05T14:45:00Z'],
    ['posta-slovenije', '2026-10-08T16:07:00Z', '2026-10-08T18:07:00+03:00'],
    ['posta-slovenije', '2026-03-02T16:07:00Z', '2026-03-02T17:07:00+02:00'],
    ['postnord', '2026-10-23T10:23:00Z', '2026-10-23T10:23:00+02:00'],
    ['correios-br', '2026-11-11T00:00:00Z', '2026-11-10T21:00:00+08:00'],
  ])('reads a %s scan stored as %s on the clock it was labelled with', (source, stored, current) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    expect(policy?.requireProviderCode).toBe(true);
    const wall = (time: string, zone?: string) =>
      DateTime.fromISO(time, zone ? { zone } : { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    expect(wall(stored, policy?.relabelledFrom)).toBe(wall(current));
  });

  it("lets a Nova Poshta scan abroad take over the row stored from Kyiv's wall clock on the place's zone", () => {
    const policy = sameInstantIdentityPolicy('nova-poshta', { supportsScanMatching: true });
    const kyiv = DateTime.fromISO('2026-12-01T11:43:17Z', { zone: policy?.relabelledFrom }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    expect(kyiv).toBe(DateTime.fromISO('2026-12-01T13:43:17+01:00', { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss"));
  });

  it('lets a Nova Global scan take over its row in the other language, by code and country', () => {
    const policy = sameInstantIdentityPolicy('nova-global', { supportsScanMatching: true });
    expect(policy).toMatchObject({ sourceCarrierId: 'nova-global', storedSources: ['nova-global'], requireProviderCode: true,
      matchEachScan: true, relabelledFrom: 'Europe/Kyiv', matchWallClock: true });
    const scan = (description: string, location: string) => ({ stage: 'in_transit', description, providerCode: '25', location });
    const english = scan('Shipment left the transit country under customs control', 'United States of America');
    expect(policy?.matches?.(english, scan('США.Вантаж вибув з транзитної країни під митним контролем', 'US'))).toBe(true);
    expect(policy?.matches?.(scan('Order is processed for delivery', ''), scan('Оформлено замовлення на доставку', ''))).toBe(true);
    expect(policy?.matches?.(english, scan('Вантаж вибув з транзитної країни під митним контролем', 'PL'))).toBe(false);
    expect(policy?.matches?.(english, scan('Вантаж вибув з транзитної країни під митним контролем', ''))).toBe(false);
    expect(policy?.matches?.(scan('Left', 'Sample One'), scan('Left', 'Sample Two'))).toBe(false);
    // Older app versions match by the instant and code alone, so they get no policy.
    expect(sameInstantIdentityPolicy('nova-global')).toBeUndefined();
  });

  it('lets a Speedaf warehouse row take over the one stored with its labels in the wording, by the code', () => {
    expect(sameInstantIdentityPolicy('speedaf')).toEqual({
      sourceCarrierId: 'speedaf', storedSources: ['speedaf'], requireProviderCode: true, matchWallClock: true,
    });
  });

  it('requires Amazon Shipping scans to retain their event code', () => {
    // A scan stored on a local clock shows the same wall clock under +00:00.
    expect(sameInstantIdentityPolicy('amazon-shipping')).toEqual({
      sourceCarrierId: 'amazon-shipping', storedSources: ['amazon-shipping'], requireProviderCode: true, matchWallClock: true,
    });
  });

  it('keeps DPD postcode variants and universal copies eligible', () => {
    expect(sameInstantIdentityPolicy('dpd')).toEqual({
      sourceCarrierId: 'dpd', storedSources: ['dpd', 'unknown'], requireProviderCode: false,
    });
    // Dutch, Belgian and the group's own lookups read the same guest API: a reader's postcode turns its unverified rows
    // into verified scans.
    for (const carrier of ['dpd-nl', 'dpd-be', 'dpd-group']) {
      expect(sameInstantIdentityPolicy(carrier)).toEqual({ sourceCarrierId: carrier, storedSources: [carrier, 'unknown'], requireProviderCode: false });
    }
  });

  it('lets SF Express scans take over universal copies at the same instant', () => {
    expect(sameInstantIdentityPolicy('sf-express')).toEqual({
      sourceCarrierId: 'sf-express', storedSources: ['sf-express', 'unknown'], requireProviderCode: false,
    });
  });

  it.each(['', 'toString', 'gls'])('does not opt in %s', (source) => {
    expect(sameInstantIdentityPolicy(source)).toBeUndefined();
    expect(sameInstantIdentityPolicy(source, { supportsScanMatching: true })).toBeUndefined();
  });

  it.each(['dhl-ecommerce-nl', 'gls-de'])('lets a %s scan take over only the row stored with an e-mail address', (source) => {
    expect(sameInstantIdentityPolicy(source)).toBeUndefined();
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    expect(policy).toMatchObject({ sourceCarrierId: source, storedSources: [source], requireProviderCode: false, matchEachScan: true });
    const incoming = { stage: 'in_transit', description: 'Notification sent', location: 'Example Town', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Notification sent to: someone@example.com' })).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: '' }, { ...incoming, location: 'Example Town, someone@example.com 0100' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Notification sent to someone else@example' })).toBe(false);
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Delivered to: someone@example.com' })).toBe(false);
  });

  it.each(['null', '-', '待补充', 'UNI DATA CENTER'])('lets a scan without a place take over its row stored with the placeholder %s', (location) => {
    const policy = sameInstantIdentityPolicy('gls-de', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'In transport', location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming, location })).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'Example Town' }, { ...incoming, location })).toBe(false);
    expect(policy?.matches?.(incoming, incoming)).toBe(false);
    expect(policy?.matches?.(incoming, { ...incoming, location: 'Example Town' })).toBe(false);
  });

  it.each([['US, Example Town, Delivery Location', 'US, Example Town'], ['US, SYSTEM', 'US'], ['Example Town, NJ 00000 NJ 00000', 'Example Town, NJ 00000']])(
    'lets a scan at %s take over its row stored with the label', (stored, location) => {
      const policy = sameInstantIdentityPolicy('gls-de', { supportsScanMatching: true });
      const incoming = { stage: 'in_transit', description: 'In transport', location, providerCode: '' };
      expect(policy?.matches?.(incoming, { ...incoming, location: stored })).toBe(true);
      expect(policy?.matches?.({ ...incoming, location: 'Sample Town' }, { ...incoming, location: stored })).toBe(false);
    });

  it("matches a row stored with an e-mail address by its source's own evidence", () => {
    const policy = sameInstantIdentityPolicy('gofo-it', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Arrivato alla struttura di destinazione regionale GOFO', location: 'FI-ARS', providerCode: '201' };
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, description: `${stored.description} (hub@example.com)` })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, description: 'Preparazione alla consegna (hub@example.com)' })).toBe(false);
  });

  it("lets a GOFO Italy scan that lost its hub's code take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('gofo-it', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Arrivato alla struttura di destinazione regionale GOFO', location: 'FI-ARS', providerCode: '201' };
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'EXAMPLE TOWN' })).toBe(false);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, description: 'Preparazione alla consegna' })).toBe(false);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'GOFO-NA' })).toBe(true);
  });

  it('lets a GOFO France scan whose town lost its capitals or whose hub lost its code take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('gofo-fr', { supportsScanMatching: true });
    const stored = { stage: 'out_for_delivery', description: 'En cours de livraison', location: 'SAINT-MICHEL-SUR-ORGE', providerCode: '203' };
    expect(policy?.matches?.({ ...stored, location: 'Saint-Michel-sur-Orge' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: '75-LED' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'FR' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Example Town' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'Saint-Michel-sur-Orge' }, { ...stored, description: 'Livré' })).toBe(false);
    // A station's code stored recased as a town, and a delivery's town and department stored without a space.
    const agency = { stage: 'in_transit', description: 'Votre colis est arrivé à l’agence régionale GOFO de destination', location: 'Msl', providerCode: '201' };
    expect(policy?.matches?.({ ...agency, location: '' }, agency)).toBe(true);
    const delivered = { stage: 'delivered', description: 'Livré', location: "Bezons,Val-d'Oise", providerCode: '205' };
    expect(policy?.matches?.({ ...delivered, location: "Bezons, Val-d'Oise" }, delivered)).toBe(true);
    expect(policy?.matches?.({ ...delivered, location: "Bezons, Val-d'Oise" }, { ...delivered, location: 'Paris,Paris' })).toBe(false);
    for (const [id, location, spaced] of [['gofo-it', 'Milano,Milano,Lombardia', 'Milano, Milano, Lombardia'], ['gofo-nl', 'Arnhem,Gelderland', 'Arnhem, Gelderland'],
      ['gofo-es', 'Madrid,Madrid', 'Madrid, Madrid']] as const) {
      const row = { stage: 'delivered', description: 'Delivered', location, providerCode: '205' };
      expect(sameInstantIdentityPolicy(id, { supportsScanMatching: true })?.matches?.({ ...row, location: spaced }, row), id).toBe(true);
    }
  });

  it.each([
    ['chronopost', 'registered', "Colis en cours de préparation chez l'expéditeur", 'Web Services', 'CORBAS CHRONOPOST'],
    ['chronopost', 'in_transit', 'Destinataire informé par SMS ou mail', 'Service d’avisage', 'Example Town - DE (depot 0001)'],
    ['chronopost', 'in_transit', "Colis en cours d'acheminement", 'CHRONOPOST NETWORKS', 'Example Town - DE (depot 0001)'],
    ['dpd-fr', 'delivered', 'Votre colis est livré', 'Livré au destinataire', 'Agence DPD de Example Town (1)'],
    ['poczta-polska', 'in_transit', 'In transport', 'Transshipment', 'Placówka Pocztowa Example Town'],
    ['poczta-polska', 'registered', 'Electronic item data received', 'Elektroniczny Nadawca', 'Placówka Pocztowa Example Town'],
    ['posti', 'in_transit', 'Item has been registered The item can be registered several times during delivery.', 'ULKOMAILLA', 'EXAMPLE CITY'],
    ['posti', 'delivered', 'Item delivered to the recipient.', 'ULKOMAILLA', 'EXAMPLE CITY'],
    ['posti', 'in_transit', 'The item is in transport The item was picked up from the original location.', 'Posti kuljetus', 'EXAMPLE CITY'],
  ])('lets a %s scan that lost "%s" take over its stored row', (source, stage, description, dropped, place) => {
    expect(sameInstantIdentityPolicy(source)).toBeUndefined();
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: [source], requireProviderCode: false, matchEachScan: true });
    const stored = { stage, description, location: dropped, providerCode: 'X' };
    const incoming = { ...stored, description: ` ${description.toUpperCase()} `, location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: `  ${dropped.toLowerCase()}` })).toBe(true);
    // A scan that keeps a place, or a stored place, is no dropped label.
    expect(policy?.matches?.({ ...incoming, location: place }, stored)).toBe(false);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
    for (const different of [
      { ...stored, location: place },
      { ...stored, location: '' },
      { ...stored, description: 'Another scan' },
      { ...stored, stage: 'exception' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    for (const unknownStage of ['', 'unknown']) {
      expect(policy?.matches?.({ ...incoming, stage: unknownStage }, { ...stored, stage: unknownStage })).toBe(false);
    }
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it.each(['unknown', 'swiss-post', 'mondial-relay', 'ciblex', 'yanwen', '17feia'])('matches %s location enrichment only with unchanged scan evidence', (source) => {
    expect(sameInstantIdentityPolicy(source)).toBeUndefined();
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    expect(policy?.storedSources).toEqual([source]);
    expect(policy?.requireProviderCode).toBe(source === 'swiss-post');
    expect(policy?.matchEachScan).toBe(true);
    const stored = { stage: 'in_transit', description: 'Arrived at sorting centre', location: '', providerCode: 'SORT' };
    const incoming = { ...stored, location: 'Example City, France' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
    for (const different of [
      { ...stored, description: 'Departed sorting centre' },
      { ...stored, stage: 'out_for_delivery' },
      { ...stored, location: 'Another City, France' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, stage: 'pending' }, { ...stored, stage: 'pending' })).toBe(true);
    for (const stage of ['', 'unknown']) {
      expect(policy?.matches?.({ ...incoming, stage }, { ...stored, stage })).toBe(false);
    }
  });

  it('lets a Swiss Post scan stored with a bare site number lose it', () => {
    const policy = sameInstantIdentityPolicy('swiss-post', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Sorting - forwarding', location: '100000', providerCode: 'PARCEL.*.1.3001' };
    const incoming = { ...stored, location: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [
      { ...stored, location: 'Example Depot 100000' },
      { ...stored, location: 'CH' },
      { ...stored, description: 'Sorted for delivery' },
      { ...stored, stage: 'out_for_delivery' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a Swiss Post scan worded in another language take over its stored row at the same place', () => {
    const policy = sameInstantIdentityPolicy('swiss-post', { supportsScanMatching: true });
    // The app requires the same provider code at the same instant before it asks.
    const stored = { stage: 'delivered', description: 'Delivered', location: 'Example Town 999999', providerCode: 'PARCEL.*.1.4000' };
    for (const description of ['Distribué', 'Zugestellt', 'Recapitato']) {
      expect(policy?.matches?.({ ...stored, description }, stored)).toBe(true);
      expect(policy?.matches?.(stored, { ...stored, description })).toBe(true);
    }
    const revoked = { ...stored, stage: '', description: 'Delivered — Revocation' };
    expect(policy?.matches?.({ ...revoked, description: 'Distribué — Révocation' }, revoked)).toBe(true);
    for (const different of [revoked, { ...stored, location: 'Another Town 999998' }, { ...stored, location: '' }]) {
      expect(policy?.matches?.({ ...stored, description: 'Distribué' }, different)).toBe(false);
    }
  });

  it("lets a Swiss Post scan naming its facility by postcode take over the row the former tracker stored with the site's number", () => {
    const policy = sameInstantIdentityPolicy('swiss-post', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Sorted for delivery', location: 'Example Paketzentrum 999950', providerCode: 'PARCEL.*.2.1201' };
    const incoming = { ...stored, description: 'Sortiert für Zustellung', location: 'Example Paketzentrum 9999' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'example paketzentrum 9998' }, stored)).toBe(true);
    for (const different of [
      { ...stored, location: 'Another Paketzentrum 999950' },
      { ...stored, location: 'Example Paketzentrum 99995' },
      { ...stored, location: 'Example Paketzentrum' },
      { ...stored, description: 'Sorted for delivery — Revocation' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    // The former tracker's name never takes over a scan of the tracker's.
    expect(policy?.matches?.(stored, incoming)).toBe(false);
  });

  it('lets a Poczta Polska scan worded in the other language take over its stored row at the same office', () => {
    const policy = sameInstantIdentityPolicy('poczta-polska', { supportsScanMatching: true });
    const stored = { stage: 'delivered', description: 'Final delivery', location: 'Placówka Pocztowa Example Town', providerCode: 'P_D' };
    expect(policy?.matches?.({ ...stored, description: 'Doręczona' }, stored)).toBe(true);
    expect(policy?.matches?.(stored, { ...stored, description: 'Doręczona' })).toBe(true);
    for (const different of [{ ...stored, providerCode: 'P_WD' }, { ...stored, location: 'Placówka Pocztowa Another Town' }]) {
      expect(policy?.matches?.({ ...stored, description: 'Doręczona' }, different)).toBe(false);
    }
    expect(policy?.matches?.({ ...stored, providerCode: '' }, { ...stored, description: 'Doręczona', providerCode: '' })).toBe(false);
  });

  it("lets a universal copy of a Cainiao step that lost the carrier's note take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Arrived at sorting center, Carrier note: Arrived in sorting center', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...stored, description: 'Arrived at sorting center' }, stored)).toBe(true);
    for (const different of [{ ...stored, description: 'Departed from sorting center' }, { ...stored, description: 'Arrived at sorting center', location: 'Example Hub' }]) {
      expect(policy?.matches?.(different, stored)).toBe(false);
    }
  });

  it('lets a universal copy read once take over its row stored with itself in brackets after it', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Released by Customs(Released by customs)', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...stored, description: 'Released by Customs' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, description: '飞机进港' }, { ...stored, description: '飞机进港（飞机进港）' })).toBe(true);
    for (const different of [{ ...stored, description: 'Released by Customs', location: 'Example Hub' }, { ...stored, description: 'Customs' }]) {
      expect(policy?.matches?.(different, stored)).toBe(false);
    }
    expect(policy?.matches?.({ ...stored, description: '配達完了' }, { ...stored, description: '配達完了(Delivered)' })).toBe(false);
    // A label with brackets of its own, as 17TRACK relays a Juxi Express hub's departure; synthetic number.
    const own = 'Package left operation hub (lastmile tracking number EXAMPLE1 )';
    expect(policy?.matches?.({ ...stored, description: own }, { ...stored, description: `${own}(${own})` })).toBe(true);
    expect(policy?.matches?.({ ...stored, description: 'Package left operation hub' }, { ...stored, description: `${own}(${own})` })).toBe(false);
  });

  it("lets a universal copy of a MailAmericas scan with its leg take over the row stored from a copy without it", () => {
    const matches = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true })!.matches!;
    const stored = { stage: 'in_transit', description: 'Flight', location: '', providerCode: '' };
    const incoming = { ...stored, description: 'In transit to destination country. Flight' };
    expect(matches(incoming, stored)).toBe(true);
    expect(matches({ ...incoming, stage: 'accepted', description: 'Origin warehouse. Received at Origin Warehouse', location: 'HKM' },
      { ...stored, description: 'Received at origin warehouse' })).toBe(true);
    for (const other of [{ ...stored, description: 'Transshipment - Transfer' }, { ...stored, location: 'Sampleville' }, { ...stored, description: '' }]) {
      expect(matches(incoming, other), JSON.stringify(other)).toBe(false);
    }
    // Two sentences of one scan are no leg and line.
    expect(matches({ ...incoming, description: 'Arrived at the hub. Flight' }, stored)).toBe(false);
  });

  it('lets a universal copy told in another language, or with a stop, take over the row of its scan', () => {
    const matches = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true })!.matches!;
    const stored = { stage: 'in_transit', description: 'Die Sendung ist im Zielland/Zielgebiet eingetroffen', location: 'Frankreich', providerCode: '' };
    const english = { ...stored, description: 'The shipment has arrived in the destination country/destination area', location: 'France' };
    for (const [incoming, held] of [[english, stored], [stored, english], [{ ...english, location: '' }, stored],
      [{ ...english, description: `${english.description}.`, location: 'FR' }, english],
      [{ ...stored, description: 'Customs clearance at the destination has started.', stage: 'customs', location: '' },
        { ...stored, description: '目的地清关开始', stage: 'customs', location: '' }]] as const) {
      expect(matches(incoming, held), `${incoming.description} @${incoming.location}`).toBe(true);
    }
    // Another country, a town the retold scan leaves out, another stage, code or template, or two wordings of one language.
    for (const [incoming, held] of [[{ ...english, location: 'Belgium' }, stored], [{ ...english, location: '' }, { ...stored, location: 'Sampleville' }],
      [{ ...english, stage: 'customs' }, stored], [{ ...english, providerCode: 'A1' }, { ...stored, providerCode: 'B2' }],
      [{ ...english, description: 'The shipment has arrived at the parcel center' }, stored],
      [{ ...english, description: 'Arrival at inward office of exchange' }, english]] as const) {
      expect(matches(incoming, held), `${incoming.description} @${incoming.location}`).toBe(false);
    }
  });

  it('lets a PostNet event read once take over its row stored with its name repeated in brackets', () => {
    const policy = sameInstantIdentityPolicy('postnet-za', { supportsScanMatching: true });
    const stored = { stage: 'out_for_delivery', description: 'Out For Delivery (Out For Delivery)', location: 'Example Town', providerCode: '' };
    expect(policy?.matches?.({ ...stored, description: 'Out For Delivery' }, stored)).toBe(true);
    const signed = { ...stored, stage: 'delivered', description: 'Shipment delivered to Example Person(Shipment delivered to Example Person.)' };
    expect(policy?.matches?.({ ...signed, description: 'Shipment delivered to Example Person' }, signed)).toBe(true);
    for (const different of [{ ...stored, description: 'Out For Delivery', location: 'Other Town' }, { ...stored, description: 'Delivered' }]) {
      expect(policy?.matches?.(different, stored)).toBe(false);
    }
    const created = { ...stored, description: 'Shipment Created (Shipment Created at PostNet - Example)' };
    expect(policy?.matches?.({ ...created, description: 'Shipment Created' }, created)).toBe(false);
  });

  it('lets a universal copy that lost Posti\'s "abroad" label take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Item is in transport in destination country.', location: 'ULKOMAILLA', providerCode: '' };
    const incoming = { ...stored, location: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: ' ulkomailla' })).toBe(true);
    for (const different of [
      { ...stored, location: 'Example City, France' },
      { ...stored, description: 'Item has been registered' },
      { ...stored, stage: 'delivered' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a universal copy that lost a label naming no place, or the words before a depot, take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'registered', description: 'Shipping Label Created', location: 'US, SYSTEM, SYSTEM', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'SYSTEM, [US]' })).toBe(true);
    const arrival = { stage: 'in_transit', description: 'Arrival', location: '目的国', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...arrival, location: '' }, arrival)).toBe(true);
    const depot ={ stage: 'delivered', description: 'Delivered', location: 'from the operational headquarters in EXAMPLE TOWN (Example Region)', providerCode: '' };
    expect(policy?.matches?.({ ...depot, location: 'EXAMPLE TOWN (Example Region)' }, depot)).toBe(true);
    for (const different of [
      { ...depot, location: 'OTHER TOWN (Example Region)' },
      { ...depot, location: '' },
      { ...depot, stage: 'in_transit', description: 'In transit' },
    ]) expect(policy?.matches?.(different, depot)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'Example System Park, US' })).toBe(false);
  });

  it("lets a universal copy with a Post Office branch's postcode as a part of the place take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'accepted', description: 'Accepted at Parcelshop', location: 'Example Post Office [ZZ9 9ZZ]', providerCode: '' };
    const incoming = { ...stored, location: 'Example Post Office, ZZ9 9ZZ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Other Post Office, ZZ9 9ZZ' }, stored)).toBe(false);
  });

  it("lets a universal copy of a CTT scan without the site's number and kind take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Em trânsito', location: '009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: 'CENTRO DE TRATAMIENTO ADUANERO' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'C.O. EXAMPLE' }, stored)).toBe(false);
  });

  it("lets a universal copy of a YTO scan with its courier take over the row stored without them or with the hotline", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const incoming = { stage: 'accepted', description: '您的快件在【示例市】已揽收，揽收人: 示例（13000000000）', location: '', providerCode: 'InTransit_PickedUp' };
    const bare = { ...incoming, description: '您的快件在【示例市】已揽收' };
    const hotline = { ...incoming, description: `${incoming.description}【物流问题请致电（专属热线:10000）更快解决】` };
    for (const stored of [bare, hotline]) {
      expect(policy?.matches?.(incoming, stored)).toBe(true);
      expect(policy?.matches?.(incoming, { ...stored, description: stored.description.replace('示例市', '其他市') })).toBe(false);
      expect(policy?.matches?.(incoming, { ...stored, providerCode: 'InTransit_Other' })).toBe(false);
      expect(policy?.matches?.(incoming, { ...stored, location: '示例市' })).toBe(false);
    }
    // A row in the same words is the scan itself.
    expect(policy?.matches?.(incoming, incoming)).toBe(false);
  });

  it("lets a universal copy with a courier's mobile number take over the row stored without it", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const mobile = ['139', '0000', '0000'].join('');
    const stored = { stage: 'accepted', description: '【示例网点】的示例已取件', location: '示例市', providerCode: 'InTransit_PickedUp' };
    const incoming = { ...stored, description: `【示例网点】的示例（${mobile}）已取件` };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    // A copy that also adds the place it once lacked.
    expect(policy?.matches?.(incoming, { ...stored, location: '' })).toBe(true);
    for (const different of [
      { ...stored, description: '【其他网点】的示例已取件' },
      { ...stored, location: '其他市' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it("lets a universal copy of a Chronopost scan at its office take over the row stored with 17TRACK's office and label", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Shipment in transit', location: 'EXAMPLE CEDEX', providerCode: 'InTransit_Other' };
    const located = { ...incoming, location: 'EXAMPLE CEDEX, Shipment in transit', description: 'EXAMPLE CEDEX, Shipment in transit, Comment: example' };
    expect(policy?.matches?.(incoming, located)).toBe(true);
    expect(policy?.matches?.(incoming, { ...located, description: located.location })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, location: '', description: 'EXAMPLE CEDEX, Shipment in transit' })).toBe(true);
    for (const different of [
      { ...located, location: 'OTHER CEDEX, Shipment in transit', description: 'OTHER CEDEX, Shipment in transit' },
      { ...located, location: 'EXAMPLE CEDEX, Shipment delivered', description: 'EXAMPLE CEDEX, Shipment delivered' },
      { ...located, providerCode: 'InTransit_PickedUp' },
      { ...located, description: 'Shipment in transit' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it("lets a universal copy of an Israel Post line without the office ahead of its step take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const empty = { stage: 'accepted', description: ', - The item has been received for shipping', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...empty, description: 'The item has been received for shipping' }, empty)).toBe(true);
    // Stored with the office ahead and the provider's longer name for it as the location, or with no location.
    const shipped = { stage: 'in_transit', description: 'EXAMPLE INT BAG, - the item has been shipped', location: 'EXAMPLE INTERNATIONAL AIR BAG', providerCode: '' };
    const incoming = { ...shipped, description: 'The item has been shipped' };
    expect(policy?.matches?.(incoming, shipped)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'EXAMPLE INT BAG' }, { ...shipped, location: '' })).toBe(true);
    for (const different of [
      { ...shipped, description: 'EXAMPLE INT BAG, - The item is at the sorting center. Abroad' },
      { ...shipped, location: 'OTHER INTERNATIONAL AIR BAG' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, location: 'OTHER INT BAG' }, { ...shipped, location: '' })).toBe(false);
  });

  it('lets a universal copy of a Cainiao step at its town take over the row stored with the town ahead of the step', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: '[Example Town] Departed from sorting center', location: '', providerCode: '' };
    const incoming = { ...stored, description: 'Departed from sorting center', location: 'Example Town' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'Other Town' }, stored)).toBe(false);
  });

  it('lets a universal delivery in the carrier\'s own words take over the row stored as a bare "Delivered"', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'delivered', description: 'Delivered', location: '', providerCode: 'Delivered_Other' };
    const incoming = { ...stored, description: 'Delivered, signed by EXAMPLE', location: 'Example door number 4' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, { ...stored, description: ' delivered ' })).toBe(true);
    const placed = { ...stored, location: 'Example Town, CH' };
    expect(policy?.matches?.({ ...incoming, location: 'EXAMPLE TOWN, CH' }, placed)).toBe(true);
    for (const [scan, row] of [
      [incoming, placed],
      [incoming, { ...stored, providerCode: 'Delivered_PickedUp' }],
      [incoming, { ...stored, description: 'Delivered to a neighbour' }],
      [{ ...incoming, stage: 'failed_attempt' }, stored],
      [incoming, { ...stored, stage: '' }],
      // A bare "Delivered" does not take over a row stored in the carrier's words.
      [stored, { ...stored, description: 'Delivered, signed by EXAMPLE' }],
    ] as const) expect(policy?.matches?.(scan, row), JSON.stringify([scan, row])).toBe(false);
  });

  it("lets a Yanwen relay of a J&T Australia scan without its customer service line take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('yanwen', { supportsScanMatching: true });
    const stored = { stage: 'out_for_delivery', location: 'EXAMPLE DEPOT', providerCode: '',
      description: 'Your parcel is out for delivery. If you have any questions, please call customer service:130000, Thank you for your patience.' };
    const incoming = { ...stored, description: 'Your parcel is out for delivery.' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    const picked = { ...stored, stage: 'in_transit', description: 'The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000' };
    expect(policy?.matches?.({ ...picked, description: 'The parcel has been successfully picked up and is being prepared for transportation.' }, picked)).toBe(true);
    for (const different of [{ ...stored, location: 'OTHER DEPOT' }, { ...stored, stage: 'delivered' }]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a ZTO trace shown in English take over the row stored in its Chinese label, by type and place', () => {
    const policy = sameInstantIdentityPolicy('zto', { supportsScanMatching: true });
    const stored = { stage: 'delivered', description: '已签收', location: 'Example depot', providerCode: 'SIGNED' };
    const incoming = { ...stored, description: 'Signed for' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [
      { ...stored, providerCode: 'DISPATCHING' },
      { ...stored, location: 'Other depot' },
      { ...stored, description: 'Signed for by a neighbour' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it("lets a universal copy that lost a China Post office's code take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Departure from processing center', location: '示例市 99999999', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...stored, location: '示例市' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '其他市' }, stored)).toBe(false);
  });

  it("lets a universal copy that names a posting office's country, not its postcode, take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'accepted', description: 'Posting/Collection', location: 'PL99999', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: 'Poland' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: '99999' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Latvia' }, stored)).toBe(false);
  });

  it('lets a universal copy that lost a country a feed added take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const warehouse = { stage: 'in_transit', description: 'Package handed over to airline', location: 'Shanghai, United States', providerCode: '' };
    expect(policy?.matches?.({ ...warehouse, location: 'Shanghai' }, warehouse)).toBe(true);
    const hub = { stage: 'in_transit', description: 'Package picked up by last-mile carrier', location: 'Example State, United States, United States', providerCode: '' };
    expect(policy?.matches?.({ ...hub, location: 'Example State, United States' }, hub)).toBe(true);
    expect(policy?.matches?.({ ...hub, location: 'Other State, United States' }, hub)).toBe(false);
  });

  it('lets a universal copy that lost its own place after four dashes take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Departed from facility----SAMPLE TOWN, SAMPLE TOWN, GB', location: 'SAMPLE TOWN, GB', providerCode: '' };
    expect(policy?.matches?.({ ...stored, description: 'Departed from facility' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, description: 'Arrived at facility' }, stored)).toBe(false);
  });

  it('lets a universal copy that lost a "Country" label take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Item in transfer - please wait', location: 'Country, EXAMPLELAND', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: 'EXAMPLELAND' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'OTHERLAND' }, stored)).toBe(false);
  });

  it('lets a J&T Australia scan whose sentence lost its closing courtesy take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('j-and-t-au', { supportsScanMatching: true });
    const stored = { stage: 'delivered', description: 'Your parcel has been delivered.If you have any questions,please call. We look forward to serving you again.',
      location: '', providerCode: '' };
    expect(policy?.matches?.({ ...stored, description: 'Your parcel has been delivered.' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, description: 'Your parcel has been delivered.', stage: 'in_transit' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, description: 'Your parcel is out for delivery.' }, stored)).toBe(false);
  });

  it('lets a shelf scan of J&T Middle East take over the row stored under the label of the round', () => {
    const policy = sameInstantIdentityPolicy('j-and-t-middle-east', { supportsScanMatching: true });
    const stored = { stage: 'out_for_delivery', description: 'Delivering', location: 'Sampletown, Sample Province', providerCode: '5' };
    const shelf = { stage: 'in_transit', description: 'Shelf Scan', location: 'Sampletown, Sample Province, Saudi Arabia', providerCode: '5' };
    expect(policy?.matches?.(shelf, stored)).toBe(true);
    expect(policy?.matches?.({ ...shelf, location: stored.location }, stored)).toBe(true);
    expect(policy?.matches?.({ ...shelf, location: 'Sampletown, Other Province' }, stored)).toBe(false);
    expect(policy?.matches?.(shelf, { ...stored, description: 'Delivering (Sample Courier, 0500000000)' })).toBe(false);
    expect(policy?.matches?.({ ...shelf, description: 'In transit' }, stored)).toBe(false);
  });

  it("lets a DPD UK round notice that dropped its hour, a reworded depot scan, or a scan without its driver's name, take over its stored row", () => {
    const policy = sameInstantIdentityPolicy('dpd-uk', { supportsScanMatching: true });
    const round = { stage: 'out_for_delivery', description: 'Your parcel will be with you today between 14:18 and 15:18', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...round, description: 'Your parcel will be with you today' }, round)).toBe(true);
    expect(policy?.matches?.({ ...round, description: 'Your parcel has been delivered' }, round)).toBe(false);
    const missed = { stage: 'failed_attempt', description: "We missed you. Your driver Sample won't be back today but we'll be back Wed 28 October with your parcel", location: '', providerCode: '' };
    expect(policy?.matches?.({ ...missed, description: "We missed you. Your driver won't be back today but we'll be back Wed 28 October with your parcel" }, missed)).toBe(true);
    expect(policy?.matches?.({ ...missed, description: "We missed you. Your driver won't be back today but we'll be back Thu 29 October with your parcel" }, missed)).toBe(false);
    // A depot scan as it arrives, once the parcel is ready for its round, and after.
    const depot = { stage: 'in_transit', description: 'Your parcel has arrived at our depot', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...depot, description: 'Your parcel is at our depot ready for delivery' }, depot)).toBe(true);
    expect(policy?.matches?.({ ...depot, description: 'Your parcel is at our depot' }, { ...depot, description: 'Your parcel is at our depot ready for delivery' })).toBe(true);
    expect(policy?.matches?.({ ...depot, description: "We have your parcel and it's on its way to our depot" }, depot)).toBe(false);
  });

  it('lets a FAR International scan whose one-letter place is dropped take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('far-international', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Arrived at origin facility', location: 'H', providerCode: '' };
    expect(policy).toMatchObject({ matchWallClock: true });
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: 'HK' })).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'HK', stage: 'accepted' }, { ...stored, location: 'HK' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: '', description: 'Departed from sort facility' }, stored)).toBe(false);
  });

  it('lets a NACEX platform scan whose town lost its "PLAT" take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('nacex', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'En tránsito', location: 'PLATTESTVILLE', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: 'TESTVILLE' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'OTHERVILLE' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'TESTVILLE', description: 'En reparto' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'TESTVILLE' }, { ...stored, location: 'TESTVILLE' })).toBe(false);
  });

  it('lets a Speedy or DPD Romania scan whose town lost its site type take over its stored row', () => {
    for (const [carrier, type] of [['speedy', 'gr.'], ['dpd-ro', 'or.']]) {
      const policy = sameInstantIdentityPolicy(carrier!, { supportsScanMatching: true });
      const stored = { stage: 'in_transit', description: 'Arrival Scan', location: `${type} Example City`, providerCode: '1' };
      expect(policy?.matches?.({ ...stored, location: 'Example City' }, stored)).toBe(true);
      expect(policy?.matches?.({ ...stored, location: 'Other City' }, stored)).toBe(false);
      expect(policy?.matches?.({ ...stored, location: 'Example City', description: 'Departure Scan' }, stored)).toBe(false);
      expect(policy?.matches?.({ ...stored, location: 'Example City' }, { ...stored, location: 'Example City' })).toBe(false);
    }
  });

  it('lets a Vinted Go scan whose town lost a space before its comma take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('vinted-go', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'At sorting center in Example Town , FR', location: 'Example Town , FR', providerCode: 'delivery/in_transit' };
    expect(policy?.matches?.({ ...stored, location: 'Example Town, FR' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Other Town, FR' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'Example Town, FR' }, { ...stored, location: 'Example Town, FR' })).toBe(false);
  });

  it('lets a universal copy that lost a status given as its location take over its stored row', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: '离开处理中心', location: 'Departure from【Example City】', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...stored, location: 'Example City' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Other City' }, stored)).toBe(false);
    const status = { ...stored, location: 'Out For Delivery' };
    expect(policy?.matches?.({ ...status, location: '' }, status)).toBe(true);
    const airport = { ...stored, location: 'Arrival at Example Land Airport' };
    expect(policy?.matches?.({ ...airport, location: 'Example Land' }, airport)).toBe(true);
  });

  it('lets a universal copy that shows a China Post label in English take over the row stored in Chinese', () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    // A partner's scan abroad, its place cut off in the label and read from the location.
    const stored = { stage: 'out_for_delivery', description: '出门投递【ZZ Dispatching【Example Ci】', location: 'Dispatching【Example City X9X9X9】',
      providerCode: 'OutForDelivery_Other' };
    const incoming = { ...stored, description: 'Out for delivery', location: 'Example City, X9X9X9' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'Example City' }, { ...stored, location: 'Example City' })).toBe(true);
    const label = { stage: 'in_transit', description: '飞机进港', location: '', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...label, description: 'Plane has landed' }, label)).toBe(true);
    // A label stored without a location, its place in 【】 now the location.
    const departure = { stage: 'in_transit', description: '启运【示例】', location: '', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...departure, description: 'Departure', location: '示例' }, departure)).toBe(true);
    expect(policy?.matches?.({ ...departure, description: 'Departure', location: '其他' }, departure)).toBe(false);
    // A partner's scan abroad stored at a location that names no place, its country code from the label now the location.
    const abroad = { stage: 'in_transit', description: '邮件离开处理中心【FR Departure from Proc】',
      location: 'Departure from Processing Center【99/999】', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.({ ...abroad, description: 'Departure from processing center', location: 'FR' }, abroad)).toBe(true);
    expect(policy?.matches?.({ ...abroad, description: 'Departure from processing center', location: 'DE' }, abroad)).toBe(false);
    // A forwarder's wording stored with its place in brackets after it, the place now the location.
    const received = { stage: 'in_transit', description: 'Airline received【Example Port】', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...received, description: 'Airline received', location: 'Example Port' }, received)).toBe(true);
    expect(policy?.matches?.({ ...received, description: 'Airline received', location: 'Other Port' }, received)).toBe(false);
    expect(policy?.matches?.({ ...received, description: 'Departure', location: 'Example Port' }, received)).toBe(false);
    expect(policy?.matches?.({ ...received, description: 'Airline received', location: 'Example Port' },
      { ...received, location: 'EXP' })).toBe(false);
    // A USPS scan stored with its location repeated after its wording, now left out there.
    const departed = { stage: 'in_transit', description: 'Departed USPS Facility, EXAMPLE CITY, KY 12345', location: 'EXAMPLE CITY, KY 12345', providerCode: '' };
    expect(policy?.matches?.({ ...departed, description: 'Departed USPS Facility' }, departed)).toBe(true);
    expect(policy?.matches?.({ ...departed, description: 'Departed USPS Facility', location: 'OTHER CITY, KY 12345' }, departed)).toBe(false);
    expect(policy?.matches?.({ ...departed, description: 'Arrived at USPS Facility' }, departed)).toBe(false);
    expect(policy?.matches?.(departed, { ...departed, description: 'Departed USPS Facility' })).toBe(false);
    for (const different of [
      { ...stored, description: '邮件到达处理中心【ZZ Arriyal at Processin】' },
      { ...stored, location: 'Dispatching【Other City X9X9X9】' },
      { ...stored, providerCode: 'Delivered_Other' },
      { ...stored, description: '运输中' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
  });

  it('matches a Cainiao scan whose town has left its wording for its location', () => {
    expect(sameInstantIdentityPolicy('aliexpress')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['aliexpress'], requireProviderCode: false, matchEachScan: true });
    const stored = { stage: 'out_for_delivery', description: '[Example City] Out for delivery', location: '', providerCode: '' };
    const incoming = { ...stored, description: 'Out for  delivery', location: 'Example City' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
    for (const different of [
      { ...stored, description: '[Another City] Out for delivery' },
      { ...stored, description: 'Out for delivery' },
      { ...stored, location: 'Example City' },
      { ...stored, stage: 'delivered' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    for (const stage of ['', 'unknown']) {
      expect(policy?.matches?.({ ...incoming, stage }, { ...stored, stage })).toBe(false);
    }
    // A town written after its country, "[USA,EXAMPLE CITY]", left the wording as "EXAMPLE CITY, USA".
    const countryFirst = { ...stored, stage: 'in_transit', description: '[USA,EXAMPLE CITY] Arrived at local delivery center' };
    const moved = { ...countryFirst, description: 'Arrived at local delivery center', location: 'EXAMPLE CITY, USA' };
    expect(policy?.matches?.(moved, countryFirst)).toBe(true);
    expect(policy?.matches?.({ ...moved, location: 'ANOTHER CITY, USA' }, countryFirst)).toBe(false);
    // So did a town in capitals alone, "[EXAMPLE CITY]".
    const capitals = { ...stored, stage: 'in_transit', description: '[EXAMPLE CITY] Departed from destination country/region sorting center' };
    expect(policy?.matches?.({ ...capitals, description: 'Departed from destination country/region sorting center', location: 'EXAMPLE CITY' }, capitals))
      .toBe(true);
    // So did a country alone, with or without a postcode.
    const country = { ...stored, stage: 'in_transit', description: '[Spain 00000] Arrived at pick-up point' };
    expect(policy?.matches?.({ ...country, description: 'Arrived at pick-up point', location: '00000, Spain' }, country)).toBe(true);
    const code = { ...stored, stage: 'in_transit', description: '[ES] Out for delivery' };
    expect(policy?.matches?.({ ...code, description: 'Out for delivery', location: 'ES' }, code)).toBe(true);
    // So did a US town with its state and ZIP code.
    const state = { ...stored, stage: 'in_transit', description: '[Example City, CA 00000] Arrived at destination country/region sorting center' };
    expect(policy?.matches?.({ ...state, description: 'Arrived at destination country/region sorting center', location: 'Example City, CA 00000' }, state)).toBe(true);
  });

  it('lets an LBC scan gain its town and drop a representative\'s name with its provider code', () => {
    expect(sameInstantIdentityPolicy('lbc-express')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('lbc-express', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['lbc-express'], requireProviderCode: true, matchEachScan: true });
    const stored = { stage: 'accepted', description: 'Shipment has been received at  EXAMPLE HUB.', location: '', providerCode: '0' };
    const incoming = { ...stored, stage: 'in_transit', description: 'Shipment has been received at EXAMPLE HUB.', location: 'EXAMPLE TOWN, EXAMPLE PROVINCE' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Shipment has been received at ANOTHER HUB.' },
      { ...stored, location: 'ANOTHER TOWN, EXAMPLE PROVINCE' },
      { ...stored, providerCode: '8810' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    const release = { stage: 'delivered', description: 'Released to authorized representative', location: 'EXAMPLE TOWN, EXAMPLE PROVINCE', providerCode: '5' };
    const named = { ...release, description: 'Released to authorized representative EXAMPLE PERSON 10/02/2026.', location: '' };
    expect(policy?.matches?.(release, named)).toBe(true);
    expect(policy?.matches?.(named, release)).toBe(false);
    expect(policy?.matches?.(release, { ...named, description: 'Released to EXAMPLE PERSON' })).toBe(false);
  });

  it('lets a Poste Italiane depot scan gain its town and province', () => {
    expect(sameInstantIdentityPolicy('poste-italiane')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('poste-italiane', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['poste-italiane'], requireProviderCode: false, matchEachScan: true });
    const stored = { stage: 'in_transit', description: 'la spedizione è in transito', location: '', providerCode: '' };
    const incoming = { ...stored, location: 'EXAMPLE TOWN (XX), IT' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    // A row stored with the town and province alone gains the country.
    expect(policy?.matches?.(incoming, { ...stored, location: 'EXAMPLE TOWN (XX)' })).toBe(true);
    for (const different of [
      { ...stored, description: 'la spedizione è in consegna' },
      { ...stored, location: 'UFFICIO DI PROVA' },
      { ...stored, location: 'OTHER TOWN (XX)' },
      { ...stored, location: 'EXAMPLE TOWN (YY)' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, location: 'UFFICIO DI PROVA' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...incoming, location: 'UFFICIO DI PROVA, IT' }, { ...stored, location: 'UFFICIO DI PROVA' })).toBe(false);
  });

  it('lets a DHL eCommerce scan stored with its country twice take the location with it once', () => {
    expect(sameInstantIdentityPolicy('dhl-ecommerce')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('dhl-ecommerce', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['dhl-ecommerce'], requireProviderCode: false, matchEachScan: true });
    const stored = { stage: 'in_transit', description: 'PROCESSED', location: 'Sampleton, IL, US, US', providerCode: '' };
    const incoming = { ...stored, location: 'Sampleton, IL, US' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [
      { ...stored, description: 'ARRIVED' },
      { ...stored, stage: 'out_for_delivery' },
      { ...stored, location: 'Otherton, IL, US, US' },
      { ...stored, location: 'Sampleton, IL, US' },
      { ...stored, location: '' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a DHL eCommerce Poland scan reworded at the same instant and place take over its stored row', () => {
    expect(sameInstantIdentityPolicy('dhl-ecommerce-pl')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('dhl-ecommerce-pl', { supportsScanMatching: true });
    // Its history keeps facility-local clocks, so a better deduced zone still finds the row too.
    expect(policy).toMatchObject({
      sourceCarrierId: 'dhl-ecommerce-pl', storedSources: ['dhl-ecommerce-pl'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'accepted', description: 'The shipment has reached DHL terminal in Example Town.', location: 'Example Town', providerCode: '' };
    const incoming = { ...stored, stage: 'in_transit', description: 'The shipment has reached DHL terminal in Example Town. Planned date of delivery to: 04-11-2026.' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: ' Example Town ' }, stored)).toBe(true);
    for (const different of [
      { ...stored, location: 'Other Town' },
      { ...stored, location: '' },
      { ...stored, description: ' ' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    // A scan with no place is the same scan in the same words, or a terminal arrival that gained its day.
    const unplaced = { ...stored, location: '' };
    expect(policy?.matches?.({ ...unplaced, description: ' the shipment has reached DHL terminal  in Example Town. ' }, unplaced)).toBe(true);
    const blank = { ...unplaced, description: 'The shipment has reached DHL terminal.' };
    const planned = { ...unplaced, stage: 'in_transit', description: 'The shipment has reached DHL terminal. Planned date of delivery to: 04-11-2026.' };
    const blankSorting = { ...unplaced, stage: 'in_transit', description: 'The shipment is handled in Sorting Center' };
    expect([planned, blankSorting].map((scan) => [blank, blankSorting].map((row) => policy?.matches?.(scan, row)))).toEqual([[true, false], [false, true]]);
    // Or the same scan in the page's other language, as its map reads both.
    const english = { ...unplaced, stage: 'delivered', description: 'Delivered to customer.' };
    expect(policy?.matches?.({ ...english, description: 'Przesyłka doręczona do Odbiorcy.' }, english)).toBe(true);
    expect(policy?.matches?.({ ...english, description: 'Przesyłka w transporcie do oddziału doręczającego.' }, english)).toBe(false);
    expect(policy?.matches?.({ ...english, description: 'Unread wording' }, { ...english, description: 'Other unread wording' })).toBe(false);
    // The page translates some places too: the same scan at the place in the other language takes the row over.
    const named = { stage: 'in_transit', description: 'The shipment has reached DHL Terminal Example (branch in Sample)', location: 'Example (branch in Sample)', providerCode: '' };
    const polish = { ...named, description: 'Przesyłka dotarła do oddziału DHL eCommerce Example (z siedzibą w Samplu).', location: 'Example (z siedzibą w Samplu)' };
    expect(policy?.matches?.(polish, named)).toBe(true);
    expect(policy?.matches?.({ ...polish, description: 'Przesyłka jest obsługiwana w Centrum Sortowania' }, named)).toBe(false);
    expect(policy?.matches?.({ ...polish, description: 'Unread wording' }, { ...named, description: 'Unread wording' })).toBe(false);
    // The page lists a terminal arrival and its sorting at one minute and place: each scan in Polish takes only its own row.
    const terminal = { ...stored, stage: 'in_transit', description: 'The shipment has reached DHL terminal in Example Town. Planned date of delivery to: 04-11-2026.' };
    const sorting = { ...stored, stage: 'in_transit', description: 'The shipment is handled in Sorting Center' };
    const polishTerminal = { ...terminal, description: 'Przesyłka dotarła do oddziału nadawczego DHL Parcel Example Town. Przewidywana data doręczenia do: 04-11-2026.' };
    const polishSorting = { ...sorting, description: 'Przesyłka jest obsługiwana w Centrum Sortowania' };
    expect([polishTerminal, polishSorting].map((scan) => [terminal, sorting].map((row) => policy?.matches?.(scan, row)))).toEqual([[true, false], [false, true]]);
    expect(policy?.matches?.({ ...stored, description: 'Unread wording' }, sorting)).toBe(true);
  });

  it('lets a DHL Express record take over the row the other feed stored, by wall clock, place and wording', () => {
    expect(sameInstantIdentityPolicy('dhl-express')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('dhl-express', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'dhl-express', storedSources: ['dhl-express'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    expect(policy?.relabelledFrom).toBeUndefined();
    // The global portal's record carries DHL's code; the mobile API's has none, and its stage may differ.
    const stored = { stage: 'customs', description: 'Customs clearance status updated', location: 'EXAMPLE CITY - ITALY', providerCode: 'RR' };
    const incoming = { ...stored, stage: 'in_transit', description: ' customs clearance  status updated ', location: 'EXAMPLE CITY - ITALY ', providerCode: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    expect(policy?.matches?.(stored, stored)).toBe(true);
    for (const different of [
      { ...stored, description: 'Clearance processing complete at EXAMPLE CITY - ITALY' },
      { ...stored, location: 'ANOTHER CITY - ITALY' },
      { ...stored, location: '' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...stored, providerCode: 'SD' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('lets a scan a better deduced zone re-dates take over its row, for a carrier giving wall clocks in no stated zone', () => {
    expect(sameInstantIdentityPolicy('evri')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('evri', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'evri', storedSources: ['evri'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'Your parcel has arrived at the airport', location: 'XYZ Airport', providerCode: '' };
    const incoming = { ...stored, description: ' your parcel has arrived  at the airport', location: 'XYZ Airport ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    expect(policy?.matches?.({ ...incoming, providerCode: 'A1' }, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, description: 'Your parcel has left the airport' })).toBe(false);
    expect(policy?.matches?.({ ...incoming, providerCode: 'A1' }, { ...stored, providerCode: 'B2' })).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('lets a scan whose place or words a release cleans take over its row, for a carrier with no policy of its own', () => {
    for (const source of ['aramex', 'buffalo-ex', 'uniuni']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true })!;
      const stored = { stage: 'in_transit', description: 'Flight departed on Dec? 12.', location: 'Carrier Update, Example Country', providerCode: 'A1' };
      // Another place, or none, beside the same words, punctuation aside, and a code that agrees.
      for (const incoming of [{ ...stored, location: 'Example Country' }, { ...stored, location: '' }, { ...stored, location: 'Example Country', providerCode: '' },
        { ...stored, description: 'Flight departed on Dec 12.' },
        // Other words beside the same place and code.
        { ...stored, description: 'Flight departed' }]) expect(policy.matches!(incoming, stored), `${source} ${JSON.stringify(incoming)}`).toBe(true);
      for (const different of [{ ...stored, stage: 'customs', location: '' }, { ...stored, providerCode: 'B2', location: '' }, { ...stored, description: '', location: '' },
        { ...stored, description: 'Flight departed', location: '' }, { ...stored, description: 'Flight departed', providerCode: 'B2' },
      ]) expect(policy.matches!(different, stored), `${source} ${JSON.stringify(different)}`).toBe(false);
      // Without a code, other words are another scan's.
      expect(policy.matches!({ ...stored, description: 'Flight departed', providerCode: '' }, { ...stored, providerCode: '' })).toBe(false);
      // A row whose stage is not known is not told from another's.
      expect(policy.matches!({ ...stored, stage: 'unknown', location: '' }, { ...stored, stage: 'unknown' })).toBe(false);
    }
  });

  it('lets any carrier\'s scan a release reads on another clock take over the row showing its wall clock, and nothing else at its instant', () => {
    for (const source of ['dhl-ecommerce-nl', 'freightways-global', 'chuanshanjia', 'juxi-express', 'gzyl']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
      expect(policy, source).toMatchObject({ sourceCarrierId: source, storedSources: [source], matchEachScan: true, matchWallClock: true });
      const scan = { stage: 'in_transit', description: 'Departed facility', location: 'Sample City', providerCode: '' };
      expect(policy?.matches?.(scan, { ...scan, description: 'Arrived at facility' }), source).toBe(false);
      expect(sameInstantIdentityPolicy(source), source).toBeUndefined();
    }
  });

  it('lets a 4PX row its facility\'s offset re-dates take over the row stored under the partner\'s, by wall clock', () => {
    expect(sameInstantIdentityPolicy('four-px', { supportsScanMatching: true })).toMatchObject({ matchWallClock: true });
  });

  it('lets a DHL arrival notice shown without its partner link take over the row stored with it', () => {
    expect(sameInstantIdentityPolicy('dhl')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('dhl', { supportsScanMatching: true });
    // A scan abroad, now on its country's clock, takes over the row stored under Germany's offset.
    expect(policy).toMatchObject({ storedSources: ['dhl'], requireProviderCode: false, matchEachScan: true, matchWallClock: true });
    const notice = 'The shipment has arrived in the destination country and will be handed over to the delivery company.';
    const incoming = { stage: 'in_transit', description: notice, location: 'Example Country', providerCode: '' };
    for (const link of ['https://www.example.com/', '']) {
      const stored = { ...incoming, description: `${notice} (Homepage / online shipment tracking: ${link})` };
      expect(policy?.matches?.(incoming, stored)).toBe(true);
      expect(policy?.matches?.(stored, incoming)).toBe(false);
      expect(policy?.matches?.(incoming, { ...stored, location: 'Another Country' })).toBe(false);
      expect(policy?.matches?.({ ...incoming, description: 'Another notice' }, stored)).toBe(false);
    }
    expect(policy?.matches?.(incoming, incoming)).toBe(false);
  });

  it('lets a DHL scan worded in the other language take over its stored row by stage and place', () => {
    const policy = sameInstantIdentityPolicy('dhl', { supportsScanMatching: true });
    const english = { stage: 'in_transit', description: 'The shipment has arrived in the destination country/destination area.', location: 'United Kingdom', providerCode: '' };
    const german = { ...english, description: 'Die Sendung ist im Zielland/Zielgebiet eingetroffen.', location: 'Großbritannien' };
    expect(policy?.matches?.(german, english)).toBe(true);
    expect(policy?.matches?.(english, german)).toBe(true);
    const delivered = { stage: 'delivered', description: 'The shipment has been successfully delivered', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...delivered, description: 'Die Sendung wurde zugestellt.' }, delivered)).toBe(true);
    for (const different of [{ ...english, stage: 'customs' }, { ...english, location: 'France' }, { ...german, description: 'Die Sendung ist im Paketzentrum eingetroffen.' }]) {
      expect(policy?.matches?.(german, different)).toBe(false);
    }
    // DHL dates the arrival abroad and the scans after it at one instant: what they say tells them apart.
    const center = { ...english, description: 'The shipment has arrived at the parcel center' };
    expect(policy?.matches?.({ ...german, description: 'Die Sendung ist im Paketzentrum eingetroffen.' }, center)).toBe(true);
    expect(policy?.matches?.(german, center)).toBe(false);
  });

  it('lets a DPD Poland scan worded in the other language take over its stored row by place', () => {
    expect(sameInstantIdentityPolicy('dpd-pl')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('dpd-pl', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['dpd-pl'], requireProviderCode: false, matchEachScan: true });
    const english = { stage: 'in_transit', description: 'Parcel received by DPD depot', location: '', providerCode: '' };
    // The Polish page tells a depot abroad apart where the English one words it as at home.
    for (const wording of ['Przyjęcie przesyłki w oddziale DPD', 'Przeładunek w sortowni za granicą']) {
      const polish = { ...english, description: wording };
      expect(policy?.matches?.(polish, english)).toBe(true);
      expect(policy?.matches?.(english, polish)).toBe(true);
      for (const different of [{ ...english, description: 'Parcel delivered' }, { ...english, location: 'Example Town' }]) {
        expect(policy?.matches?.(polish, different)).toBe(false);
      }
    }
    expect(policy?.matches?.({ ...english, description: 'Przesyłka doręczona' }, english)).toBe(false);
    // A row stored before its depot had a town, in either language, but no row of another town and no scan that lost its town.
    const placed = { ...english, location: 'Warszawa, PL' };
    for (const stored of [english, { ...english, description: 'Przyjęcie przesyłki w oddziale DPD' }]) {
      expect(policy?.matches?.(placed, stored)).toBe(true);
      expect(policy?.matches?.(stored, { ...placed, description: stored.description })).toBe(false);
    }
    expect(policy?.matches?.(placed, { ...english, location: 'Wrocław, PL' })).toBe(false);
    expect(policy?.matches?.(placed, { ...english, description: 'Parcel delivered' })).toBe(false);
    expect(policy?.matches?.(english, english)).toBe(false);
  });

  it('lets a GLS Italy scan shown in English take over the row stored with its Italian sentence', () => {
    const policy = sameInstantIdentityPolicy('gls-it', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['gls-it'], requireProviderCode: false, matchEachScan: true });
    const english = { stage: 'in_transit', description: 'Shipment in transit.', location: 'Example Town', providerCode: '' };
    const italian = { ...english, description: 'In transito.' };
    expect(policy?.matches?.(english, italian)).toBe(true);
    for (const different of [{ ...italian, description: 'Arrivata nella Sede GLS locale.' }, { ...italian, location: 'Another Town' }]) {
      expect(policy?.matches?.(english, different)).toBe(false);
    }
    expect(policy?.matches?.(english, english)).toBe(false);
  });

  it('lets a Russian Post acceptance shown in English take over the row stored with its Russian label', () => {
    const policy = sameInstantIdentityPolicy('russian-post', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['russian-post'], requireProviderCode: false, matchEachScan: true });
    const english = { stage: 'accepted', description: 'Simplified acceptance, pre-filled', location: 'Example City, Russia', providerCode: '1.7' };
    const russian = { ...english, description: 'Упрощенный предзаполненный' };
    expect(policy?.matches?.(english, russian)).toBe(true);
    for (const different of [{ ...russian, location: 'Another City, Russia' }, { ...russian, providerCode: '1.8' }, { ...russian, description: 'Упрощенный предоплаченный' }]) {
      expect(policy?.matches?.(english, different)).toBe(false);
    }
    expect(policy?.matches?.(english, english)).toBe(false);
  });

  it('lets a Posti scan whose status now ends with a full stop take over the row stored without it', () => {
    const policy = sameInstantIdentityPolicy('posti', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Item has been registered The item can be registered several times.', location: 'EXAMPLE CITY', providerCode: '' };
    const incoming = { ...stored, description: 'Item has been registered. The item can be registered several times.' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
    for (const different of [
      { ...stored, stage: 'pending' },
      { ...stored, location: 'ANOTHER CITY' },
      { ...stored, description: 'Item has been sorted The item can be registered several times.' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: 'Item has been registered! The item can be registered several times.' }, stored)).toBe(false);
  });

  it('reads a Posti copy of an origin post\'s scan stored on Helsinki\'s clock at the wall clock it now carries, by wording', () => {
    const policy = sameInstantIdentityPolicy('posti', { supportsScanMatching: true });
    expect(policy).toMatchObject({ requireProviderCode: false, relabelledFrom: 'Europe/Helsinki' });
    const wall = (time: string, zone?: string) =>
      DateTime.fromISO(time, zone ? { zone } : { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    expect(wall('2026-10-23T09:44:00Z', policy?.relabelledFrom)).toBe(wall('2026-10-23T12:44:00+02:00'));
    expect(wall('2026-01-12T09:00:00Z', policy?.relabelledFrom)).toBe(wall('2026-01-12T11:00:00+01:00'));
  });

  it('lets a Pitney Bowes import declaration shown without its country, and a clearance shown in words, take over their rows', () => {
    const policy = sameInstantIdentityPolicy('pitney-bowes', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['pitney-bowes'], requireProviderCode: false, matchEachScan: true, matchWallClock: true });
    const declaration = { stage: 'customs', description: 'Customs Clearance', location: '', providerCode: '' };
    expect(policy?.matches?.(declaration, declaration)).toBe(true);
    expect(policy?.matches?.(declaration, { ...declaration, location: 'ZZ' })).toBe(true);
    for (const stored of [{ ...declaration, location: 'Sample City, ZZ' }, { ...declaration, location: 'ZZ', stage: 'in_transit' }]) {
      expect(policy?.matches?.(declaration, stored)).toBe(false);
    }
    expect(policy?.matches?.({ ...declaration, description: 'Arrived Facility' }, { ...declaration, description: 'Arrived Facility', location: 'ZZ' })).toBe(false);
    const cleared = { stage: 'in_transit', description: 'Customs import cleared', location: 'ZZ', providerCode: 'B2C ClearanceStatus4' };
    const stored = { ...cleared, description: 'B2C ClearanceStatus4', providerCode: '' };
    expect(policy?.matches?.(cleared, stored)).toBe(true);
    expect(policy?.matches?.(stored, cleared)).toBe(false);
    for (const other of [{ ...stored, location: 'YY' }, { ...stored, description: 'B2C ClearanceStatus2' }]) {
      expect(policy?.matches?.(cleared, other)).toBe(false);
    }
    expect(policy?.matches?.({ ...cleared, providerCode: 'B2C ClearanceStatus2' }, stored)).toBe(false);
  });

  it.each(['aliexpress', 'imile'])('lets a %s scan Cainiao worded as "Carrier update" take over its row once worded as its step', (source) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Carrier update', location: '', providerCode: 'SC_TRANS_OUTBOUND_SUCCESS' };
    const incoming = { ...stored, description: 'Package left sorting center of transit' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, stage: 'unknown' }, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
    for (const different of [
      { ...stored, providerCode: '' },
      { ...stored, providerCode: 'SC_TRANS_INBOUND_SUCCESS' },
      { ...stored, location: 'Example City' },
      { ...stored, description: 'Another scan' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, { ...stored, providerCode: '' })).toBe(false);
  });

  it('keeps matching an iMile scan read twice by its evidence and wall clock', () => {
    const policy = sameInstantIdentityPolicy('imile', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['imile'], requireProviderCode: false, matchEachScan: true, matchWallClock: true });
    const stored = { stage: 'in_transit', description: 'Departed from sorting center', location: 'Example Hub', providerCode: 'SC_OUTBOUND_SUCCESS' };
    expect(policy?.matches?.({ ...stored, description: ' departed from  sorting center' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, providerCode: 'OTHER' }, stored)).toBe(false);
    // A row stored with iMile's brackets keeps its row once worded without them.
    const bracketed = { stage: 'in_transit', description: '【Example Hub】Arrived.', location: 'Example Hub', providerCode: '1002' };
    expect(policy?.matches?.({ ...bracketed, description: 'Arrived.' }, bracketed)).toBe(true);
    const away = { ...bracketed, description: '【<EXA>】 Clearance start.', location: '' };
    expect(policy?.matches?.({ ...away, description: 'EXA: Clearance start.' }, away)).toBe(true);
    expect(policy?.matches?.({ ...away, description: 'Clearance start.' }, away)).toBe(false);
    // A row stored with the flight booked for the parcel keeps its row once worded without it.
    const booked = { stage: 'in_transit', description: 'Origin port warehouse receive，Flight Schedule ETD【EXA】<2026-01-02 03:04:05>, ETA【EXB】<2026-01-02 06:07:08>.', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...booked, description: 'Origin port warehouse receive' }, booked)).toBe(true);
    // A row that only booked a flight has no scan to take it over.
    const flight = { ...booked, description: 'Flight Schedule ETD【EXA】<2026-01-02 03:04:05>, ETA【EXB】<2026-01-02 06:07:08>.' };
    expect(policy?.matches?.(flight, flight)).toBe(false);
    // A delivery stored with its depot and without the receiver type naming its place keeps its row once read with it and without the depot.
    const delivered = { stage: 'delivered', description: 'Your order has been delivered successfully.', location: 'Example01', providerCode: '2060' };
    const read = { ...delivered, description: 'Your order has been delivered successfully, Receiver Type: Mail box.', location: '' };
    expect(policy?.matches?.(read, delivered)).toBe(true);
    expect(policy?.matches?.({ ...read, location: '' }, { ...delivered, description: 'Your order has been delivered successfully, Receiver Type:【Mail box】.' })).toBe(true);
    expect(policy?.matches?.({ ...read, description: 'Your order has been received.' }, delivered)).toBe(false);
    // Only a delivery drops its station.
    expect(policy?.matches?.({ ...bracketed, description: 'Arrived.', location: '' }, bracketed)).toBe(false);
    // A hub's handling scan stored with its operator's name and its bag's and trunk run's numbers keeps its row once worded without them.
    const handled = { stage: 'in_transit', description: 'Bag/Pallet[B0000001]is offloaded.Trunk UUID 1-0000000001.The Operator is Sample Person', location: 'DC-EX1', providerCode: '1002' };
    expect(policy?.matches?.({ ...handled, description: 'Bag/Pallet[B0000001]is offloaded.Trunk UUID 1-0000000001.' }, handled)).toBe(true);
    expect(policy?.matches?.({ ...handled, description: 'Bag/Pallet is offloaded.' }, handled)).toBe(true);
    expect(policy?.matches?.({ ...handled, description: 'Bag/Pallet is loaded.' }, handled)).toBe(false);
  });

  it('lets a DHLink node stored with its row’s clock in its wording keep its row once worded without it', () => {
    const policy = sameInstantIdentityPolicy('dhlink', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['dhlink'], requireProviderCode: false, matchEachScan: true, matchWallClock: true });
    const stored = { stage: 'delivered', description: 'Shipment has delivered at 2026-01-02 03:04:05', location: 'Example City, KY, US', providerCode: '' };
    const incoming = { ...stored, description: 'Shipment has delivered' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [
      { ...stored, location: 'Example Town, KY, US' },
      { ...stored, description: 'Shipment has delivered at the front door' },
      { ...stored, description: 'Shipment has arrived at 2026-01-02 03:04:05' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: ' at 2026-01-02 03:04:05' })).toBe(false);
  });

  it('lets a DHLink node shown in English take over the row stored in Chinese or in both languages', () => {
    const policy = sameInstantIdentityPolicy('dhlink', { supportsScanMatching: true });
    const cleared = { stage: 'in_transit', description: 'Customs export clearance completed', location: '', providerCode: '' };
    expect(policy?.matches?.(cleared, { ...cleared, description: '国内清关完成' })).toBe(true);
    const airport = { ...cleared, description: 'Arriving at the airport - arranging flights' };
    expect(policy?.matches?.(airport, { ...airport, description: 'Arriving at the airport - arranging flights/到达机场-安排航班中' })).toBe(true);
    for (const different of [
      { ...cleared, description: '国内清关完成', location: 'Sample Town' },
      { ...cleared, description: '到达机场-安排航班中' },
      { ...cleared, description: 'Sample wording/国内清关完成' },
    ]) expect(policy?.matches?.(cleared, different)).toBe(false);
  });

  it('lets a partner’s scan DHLink relays take over the row stored with its place’s town and state before its wording', () => {
    const policy = sameInstantIdentityPolicy('dhlink', { supportsScanMatching: true });
    const processed = { stage: 'in_transit', description: 'Parcel processed.', location: 'Sampletown IL, US', providerCode: '' };
    expect(policy?.matches?.(processed, { ...processed, description: 'Sampletown IL, Parcel processed.' })).toBe(true);
    for (const different of [
      { ...processed, description: 'Othertown IL, Parcel processed.' },
      { ...processed, description: 'Sampletown IL, Parcel scanned and in transit.' },
      { ...processed, description: 'Sampletown IL, Parcel processed.', location: '' },
    ]) expect(policy?.matches?.(processed, different)).toBe(false);
  });

  it('lets a DHLink scan shown without a place take over the row stored with only a country, or a placeholder, as its place', () => {
    const policy = sameInstantIdentityPolicy('dhlink', { supportsScanMatching: true });
    const handed = { stage: 'in_transit', description: 'Package handed over to airline', location: '', providerCode: '' };
    expect(policy?.matches?.(handed, { ...handed, location: 'Canada' })).toBe(true);
    const label = { stage: 'registered', description: 'Shipping Label Created', location: '', providerCode: '' };
    expect(policy?.matches?.(label, { ...label, location: 'SYSTEM, US', stage: 'accepted' })).toBe(true);
    expect(policy?.matches?.(label, { ...label, location: 'SYSTEM, Sample Town' })).toBe(false);
    // A forwarder's name stored as the place, with the destination's code.
    const departed = { stage: 'in_transit', description: 'Package departed from the warehouse', location: '', providerCode: 'WH011' };
    expect(policy?.matches?.(departed, { ...departed, location: 'SAMPLEEXP, US' })).toBe(true);
    for (const different of [
      { ...handed, location: 'Sample Town' },
      { ...handed, location: 'Canada', description: 'Package departed from the warehouse' },
    ]) expect(policy?.matches?.(handed, different)).toBe(false);
    expect(policy?.matches?.({ ...handed, location: 'Sample Town' }, { ...handed, location: 'Canada' })).toBe(false);
  });

  it('lets a DHLink scan shown with its town alone take over the row stored with a forwarder\'s name beside that town', () => {
    const policy = sameInstantIdentityPolicy('dhlink', { supportsScanMatching: true });
    const received = { stage: 'accepted', description: 'Package received & scanned at warehouse', location: 'SAMPLETOWN', providerCode: '' };
    expect(policy?.matches?.(received, { ...received, location: 'Sample Logistics, SAMPLETOWN' })).toBe(true);
    for (const different of [
      { ...received, location: 'Sample Logistics, OTHERTOWN' },
      { ...received, location: 'Sample Logistics, SAMPLETOWN', description: 'Package departed from the warehouse' },
    ]) expect(policy?.matches?.(received, different)).toBe(false);
  });

  it('lets a LinHan row read on Beijing time take over the row stored on its town’s zone, by wall clock, town and wording', () => {
    expect(sameInstantIdentityPolicy('linhan')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('linhan', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'linhan', storedSources: ['linhan'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'Leaving the sorting center', location: 'Sample City', providerCode: '' };
    const incoming = { ...stored, description: ' leaving the  Sorting Center', location: 'Sample City ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Arrive at the sorting and distribution center' },
      { ...stored, location: 'Sample Town' },
      { ...stored, location: '' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('lets a CTTYEX row read on Beijing time take over the row stored from its wall clock, by wording and place, the place once in the wording', () => {
    expect(sameInstantIdentityPolicy('cttyex')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('cttyex', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'cttyex', storedSources: ['cttyex'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'Arrive at the receiving point', location: '', providerCode: '' };
    const incoming = { ...stored, stage: 'accepted', description: ' arrive at the  Receiving Point' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Arrive at the cross border receiving point' },
      { ...stored, location: 'Sample City' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
    // A row abroad stored with its town, state and ZIP code in the wording.
    const placed = { stage: 'in_transit', description: 'Leaving the sorting center', location: 'Sample City, Sample State', providerCode: '' };
    const worded = { ...placed, description: 'Sample City, Sample State, 00000 Leaving the sorting center', location: '' };
    expect(policy?.matches?.(placed, worded)).toBe(true);
    for (const different of [
      { ...worded, description: 'Other City, Sample State, 00000 Leaving the sorting center' },
      { ...worded, description: 'Sample City, Sample State, 00000 Arrive at the last mile sorting and distribution center' },
      { ...worded, location: 'Sample City' },
    ]) expect(policy?.matches?.(placed, different)).toBe(false);
    expect(policy?.matches?.(worded, placed)).toBe(false);
  });

  it.each([
    ['jrt', 'accepted', '到达收货点', 'Arrived at the receiving point', 'ARRIVAL'],
    ['jrt', 'registered', '货物电子信息已经收到', 'The electronic cargo information has been received', ''],
    // The airport row stored with the flight it books, still to come.
    ['jrt', 'in_transit', '货物已交机场,预计18号的航班 Goods delivered to airport, scheduled on flight of the 18th', 'Goods delivered to airport', ''],
    ['js-express', 'ready_for_pickup', '到达待取', 'Arrived, awaiting collection', ''],
    // A flight row stored with the day it expects, still to come.
    ['mayiyinfu', 'in_transit', '头程落地，二程预计8号的航班The first leg has arrived. The second leg is expected to depart on the 8th.', 'The first leg has arrived', ''],
    ['thhy', 'in_transit', '货物离开操作中心', 'Goods leave the operation center', 'SHIPMENT'],
    ['thhy', 'customs', '送交出口', 'Presented to export customs', 'CO_C_CR'],
    ['bestfulfill', 'registered', '下单成功，包裹待入库', 'Parcel information received', ''],
    ['bestfulfill', 'accepted', '递四方揽收', 'Shipment picked up.', 'InTransit_PickedUp'],
    ['yto', 'accepted', '业务员收件', 'Picked up', '310'],
    ['china-post', 'out_for_delivery', '派送中', 'Out for delivery', 'O_014'],
    ['china-post', 'in_transit', '邮件到达【示例市揽投部】', 'Arrival', '713'],
    ['sxw-express', 'accepted', '到达收货点', 'Arrived at the receiving point', ''],
    // A row in Chinese and then in English, shown as its English half.
    ['lingdong', 'in_transit', '航班抵达【Flight arrival】', 'Flight arrival', ''],
    ['lingdong', 'in_transit', '预计11.9航班/Scheduled flight on November 9st', 'Scheduled flight on November 9st', ''],
    ['jrt', 'in_transit', '货物已交机场,等待航班安排中 Cargo delivered to airport, pending flight arrangement', 'Cargo delivered to airport, pending flight arrangement', ''],
    ['jrt', 'in_transit', '报关已放行等待27号航班起飞 Customs released,Awaiting departure on flight of the 27th', 'Customs released,Awaiting departure on flight of the 27th', ''],
    ['jrt', 'in_transit', '航班已起飞（The flight has taken off）', 'The flight has taken off', ''],
    ['jrt', 'in_transit', 'Arriving at the airport - arranging flights/到达机场-安排航班中', 'Arriving at the airport - arranging flights', ''],
  ])('lets a %s row shown in English take over the row stored in the carrier’s Chinese, by place and code', (source, stage, chinese, english, code) => {
    expect(sameInstantIdentityPolicy(source)).toBeUndefined();
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    expect(policy).toEqual({
      sourceCarrierId: source, storedSources: [source], requireProviderCode: false, matchEachScan: true, matches: expect.any(Function),
      matchWallClock: true,
      // JS Express relays China Post's scans from a feed that keeps minutes and one that keeps seconds.
      ...(source === 'js-express' ? { matchWithinMinute: true } : {}),
      // SXW Express once read its rows abroad on Beijing's clock, China Post the taxes customs abroad asks for.
      ...(['sxw-express', 'china-post'].includes(source) ? { relabelledFrom: 'Asia/Shanghai' } : {}),
    });
    const stored = { stage, description: chinese, location: 'Sample Town', providerCode: code };
    const incoming = { ...stored, description: ` ${english.toUpperCase()} `, location: 'Sample Town ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    // The other way round, should a release show the carrier's wording again.
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: '合成的记录' },
      { ...stored, location: 'Another Town' },
      { ...stored, location: '' },
      { ...stored, description: english },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, providerCode: 'CO_C_CR' }, { ...stored, providerCode: 'SYNTHETIC' })).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('lets the rows PWB, Qilin and SHENGAO copy from a deliverer take over the rows stored on Beijing’s clock, by wall clock', () => {
    for (const source of ['pwb', 'qlgj', 'shengao']) {
      expect(sameInstantIdentityPolicy(source, { supportsScanMatching: true })).toMatchObject({
        sourceCarrierId: source, storedSources: [source], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
      });
    }
  });

  it('lets an XS Express sentence take over the row stored without the sorting centre it names', () => {
    const policy = sameInstantIdentityPolicy('xs-express', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Parcel received at', location: 'Exampletown Sorting Centre.', providerCode: '' };
    const incoming = { ...stored, description: 'Parcel received at Exampletown Sorting Centre.' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [
      { ...incoming, description: 'Parcel processed at Exampletown Sorting Centre.' },
      { ...incoming, description: 'Parcel received at Sampleville Sorting Centre.', location: 'Sampleville Sorting Centre.' },
      { ...incoming, location: '' },
    ]) expect(policy?.matches?.(different, stored), different.description).toBe(false);
  });

  it.each(['jrt', 'mayiyinfu', 'gzyl'])('lets a %s row take over the row stored with the space GBK lost as a question mark', (source) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: 'Flight is expected to take off on November?4', location: '', providerCode: '' };
    const incoming = { ...stored, description: 'Flight is expected to take off on November 4' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [
      { ...incoming, description: 'Flight is expected to take off on November 5' },
      { ...incoming, location: 'Sample Town' },
      { ...stored },
    ]) expect(policy?.matches?.(different, stored), different.description).toBe(false);
  });

  it('lets an ED POST row take over the row stored with the status the tracker glues to it and a space for a letter GBK lost', () => {
    const policy = sameInstantIdentityPolicy('ed-post', { supportsScanMatching: true });
    for (const [was, now] of [
      ['A remessa foi desembara ada pela aduanatransit', 'A remessa foi desembaraçada pela aduana'],
      ['Revis o de tributo concluída - Remessa liberadotransit', 'Revisão de tributo concluída - Remessa liberado'],
      ['【Exampletown】Arrival【F EXA-RJ】transit', '【Exampletown】Arrival【F EXA-RJ】'],
    ] as const) {
      const stored = { stage: 'customs', description: was, location: '', providerCode: '' };
      const incoming = { stage: 'in_transit', description: now, location: '', providerCode: '' };
      expect(policy?.matches?.(incoming, stored), was).toBe(true);
      for (const different of [
        { ...incoming, description: 'A remessa foi desembaraçada' },
        { ...incoming, location: 'Sample Town' },
        { ...stored },
      ]) expect(policy?.matches?.(different, stored), `${was} ${different.description}`).toBe(false);
    }
    // A row the adapter reads as stored is no reread.
    const same = { stage: 'in_transit', description: 'Package present in Brazil', location: '', providerCode: '' };
    expect(policy?.matches?.(same, { ...same, description: 'Package present in Brazil' })).toBe(false);
  });

  it('lets a JRT row take over the same row stored beside the destination’s code, in either case', () => {
    const policy = sameInstantIdentityPolicy('jrt', { supportsScanMatching: true });
    const stored = { stage: 'registered', description: 'the instruction data for this shipment have been provided by the sender to dhl electronically', location: 'de', providerCode: '' };
    const incoming = { ...stored, location: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: 'DE' })).toBe(true);
    for (const different of [
      { ...incoming, location: 'PL' },
      { ...incoming, description: 'arrival at the parcel center' },
    ]) expect(policy?.matches?.(different, stored), different.location).toBe(false);
    // A town is not a country's code.
    expect(policy?.matches?.({ ...incoming, location: 'HAGEN' }, { ...stored, location: 'hagen' })).toBe(false);
  });

  it('lets a YunExpress row read on China’s clock take over the row stored on another zone, by wall clock, place and wording', () => {
    expect(sameInstantIdentityPolicy('yunexpress')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('yunexpress', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'yunexpress', storedSources: ['yunexpress'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'International flight has departed', location: '', providerCode: '' };
    const incoming = { ...stored, description: ' international flight  has departed' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Clearence processing completed - Export' },
      { ...stored, location: 'Mainland China, CN' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
    // A place stored with its town twice is the same place read once.
    expect(policy?.matches?.({ ...incoming, location: 'EXAMPLE, ES' }, { ...stored, location: 'EXAMPLE, EXAMPLE, ES' })).toBe(true);
  });

  it("lets YunExpress's DHL pre-advice without a place take over the row stored with the destination country as its place", () => {
    const policy = sameInstantIdentityPolicy('yunexpress', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Shipment in transit to DHL', location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming, location: 'DE' })).toBe(true);
    // The line's pickup at the sender's warehouse named the country too.
    const pickup = { ...incoming, stage: 'accepted', description: "Pick up at shipper's warehouse" };
    expect(policy?.matches?.(pickup, { ...pickup, location: 'CL' })).toBe(true);
    for (const different of [
      { ...incoming, location: 'Sample Town, DE' },
      { ...incoming, description: 'Shipment is in transit to carrier', location: 'DE' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a China Post arrival or departure YunExpress relays take over the row stored with its office in the wording', () => {
    const policy = sameInstantIdentityPolicy('yunexpress', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', description: '邮件离开【示例市国际互换局】，正在发往下一站', location: '示例省示例市', providerCode: '' };
    const incoming = { ...stored, description: '邮件离开，正在发往下一站', location: '示例市国际互换局' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, description: '邮件到达' }, { ...stored, description: '邮件到达【示例市国际互换局】' })).toBe(true);
    for (const different of [
      { ...stored, description: '邮件离开【示例航空中心】，正在发往下一站' },
      { ...stored, description: '邮件到达【示例市国际互换局】' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a China Post scan YunExpress relays in English take over the row stored in Chinese', () => {
    const policy = sameInstantIdentityPolicy('yunexpress', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Departed for the next stop', location: '示例市国际互换局', providerCode: '' };
    // Stored with its office as its place, or in the wording.
    expect(policy?.matches?.(incoming, { ...incoming, description: '邮件离开，正在发往下一站' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, description: '邮件离开【示例市国际互换局】，正在发往下一站', location: '示例省示例市' })).toBe(true);
    const sorted = { ...incoming, description: 'Sorted and ready to leave', location: '示例市' };
    expect(policy?.matches?.(sorted, { ...sorted, description: '邮件已在【示例揽投部】完成分拣，准备发出' })).toBe(true);
    for (const different of [
      { ...incoming, description: '邮件到达' },
      { ...incoming, description: '邮件离开，正在发往下一站', location: '示例航空中心' },
      { ...sorted, description: '邮件已在【示例揽投部】完成分拣，准备发出' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a China Post scan YunExpress relays without the airline as its place take over the row stored with it', () => {
    const policy = sameInstantIdentityPolicy('yunexpress', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Plane has landed', location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming, description: '飞机进港', location: '邮政航空' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, location: '示例航空公司' })).toBe(true);
    for (const different of [
      { ...incoming, description: '飞机进港', location: '示例航空中心' },
      { ...incoming, description: '航空公司启运', location: '邮政航空' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a China Post scan placed in its country in English take over the row stored with the Chinese name', () => {
    const policy = sameInstantIdentityPolicy('china-post', { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: 'Arrive at the place of destination', location: 'Japan', providerCode: '516' };
    expect(policy?.matches?.(incoming, { ...incoming, location: '日本' })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, location: '日本', providerCode: '' })).toBe(true);
    const held = { stage: 'customs', description: 'Held by import customs abroad for inspection', location: 'Japan', providerCode: '493' };
    expect(policy?.matches?.(held, { ...held, description: '境外进口海关留存待验(等待提交给边境机构/安全部门)', location: '日本' })).toBe(true);
    for (const different of [
      { ...incoming, location: '美国' },
      { ...incoming, location: '日本', providerCode: '459' },
      { ...incoming, location: '日本', description: 'Arrival at processing center in the destination country' },
      { ...incoming, location: '示例市' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
  });

  it('lets a China Post clearance that is over take over the row stored as in clearance, by place and code', () => {
    const policy = sameInstantIdentityPolicy('china-post', { supportsScanMatching: true });
    const stored = { stage: 'customs', description: 'In customs clearance', location: 'SHENZHEN', providerCode: 'O_046' };
    const incoming = { ...stored, stage: 'in_transit', description: 'Export customs clearance completed' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [{ ...stored, location: 'GUANGZHOU' }, { ...stored, providerCode: 'O_043' }, { ...stored, description: 'In transit' }]) {
      expect(policy?.matches?.(incoming, different)).toBe(false);
    }
    // So do the customs' request for the recipient's declaration, once shown as its label, and the release, once in Chinese.
    const clearing = { ...stored, location: '', providerCode: 'C_006' };
    expect(policy?.matches?.({ ...clearing, description: 'Waiting for the recipient to submit the customs declaration' }, clearing)).toBe(true);
    const released = { ...incoming, location: '', providerCode: 'C_008', description: 'Released by customs' };
    expect(policy?.matches?.(released, { ...released, stage: 'customs', description: '已放行' })).toBe(true);
    expect(policy?.matches?.(released, { ...released, stage: 'customs', description: '等待用户缴税' })).toBe(false);
  });

  it('lets a ZTO International scan read on Shanghai’s clock take over the row stored on another zone, by wall clock, place, wording and code', () => {
    expect(sameInstantIdentityPolicy('zto-international')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('zto-international', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'zto-international', storedSources: ['zto-international'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'Arrival at inward office of exchange.', location: 'Sample City01', providerCode: '230' };
    const incoming = { ...stored, description: ' arrival at inward  office of exchange.', location: 'Sample City01 ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, stored)).toBe(true);
    for (const different of [
      { ...stored, description: 'Shipment out for delivery.' },
      { ...stored, location: 'Sample City02' },
      { ...stored, location: '' },
      { ...stored, providerCode: '220' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
    // A hub's scan the adapter words itself takes over the row stored under ZTO's English line.
    for (const [code, line, own] of [['2', 'Departure', 'Departed from facility'], ['3', 'Arrival', 'Arrived at facility'], ['100', 'Arrival', 'Out for delivery']] as const) {
      const hub = { ...stored, description: `${line} ${line === 'Arrival' ? 'at' : 'from'} inward office of exchange.`, providerCode: code };
      expect(policy?.matches?.({ ...hub, description: own }, hub)).toBe(true);
      expect(policy?.matches?.({ ...hub, description: own }, { ...hub, location: 'Sample City02' })).toBe(false);
    }
    expect(policy?.matches?.({ ...stored, description: 'Arrived at facility', providerCode: '3' },
      { ...stored, description: 'Departure from inward office of exchange.', providerCode: '2' })).toBe(false);
  });

  it('lets a CNE row read on Beijing time take over the row stored on its place’s zone, by wall clock, place, wording and code', () => {
    expect(sameInstantIdentityPolicy('cne')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('cne', { supportsScanMatching: true });
    expect(policy).toMatchObject({
      sourceCarrierId: 'cne', storedSources: ['cne'], requireProviderCode: false, matchEachScan: true, matchWallClock: true,
    });
    const stored = { stage: 'in_transit', description: 'Arrived at destination', location: 'EXAMPLELAND', providerCode: '2' };
    const incoming = { ...stored, description: ' arrived at  Destination', location: 'EXAMPLELAND ' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, stored)).toBe(true);
    for (const different of [
      { ...stored, description: 'Handled by local carrier', location: 'Example City' },
      { ...stored, description: 'Handled by local carrier', providerCode: '3' },
      { ...stored, providerCode: '3' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('lets a Total Express scan, and an An Post scan without a place, lose the word left where the place went', () => {
    const express = sameInstantIdentityPolicy('total-express', { supportsScanMatching: true });
    expect(express).toMatchObject({ storedSources: ['total-express'], matchEachScan: true, matchWallClock: true });
    const pickup = { stage: 'in_transit', description: 'COLETA RECEBIDA COM NC NO CD', location: '', providerCode: '69' };
    expect(express?.matches?.(pickup, { ...pickup, description: 'COLETA RECEBIDA COM NC NO CD DE' })).toBe(true);
    expect(express?.matches?.(pickup, pickup)).toBe(true);
    expect(express?.matches?.(pickup, { ...pickup, description: 'COLETA RECEBIDA COM NC NO CD DE', providerCode: '79' })).toBe(false);
    expect(express?.matches?.(pickup, { ...pickup, description: 'RECEBIDO CD DE: SGE' })).toBe(false);
    const anPost = sameInstantIdentityPolicy('an-post', { supportsScanMatching: true });
    expect(anPost).toMatchObject({ storedSources: ['an-post'], matchEachScan: true, matchWallClock: true });
    const leaving = { stage: 'in_transit', description: 'Your item is leaving a sorting office for delivery', location: '', providerCode: '50' };
    expect(anPost?.matches?.(leaving, { ...leaving, description: `${leaving.description} in` })).toBe(true);
    expect(anPost?.matches?.(leaving, { ...leaving, description: `${leaving.description} in`, location: 'Example' })).toBe(false);
    expect(anPost?.matches?.(leaving, { ...leaving, description: `${leaving.description} in`, providerCode: '49' })).toBe(false);
  });

  it('lets an MRW hub scan gain its bracketed label, and a scan lose its office\'s code', () => {
    expect(sameInstantIdentityPolicy('mrw')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('mrw', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['mrw'], requireProviderCode: false, matchEachScan: true });
    const stored = { stage: 'in_transit', description: 'En tránsito', location: '', providerCode: '' };
    const incoming = { ...stored, location: '00000 Example (Plataforma)' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Envío en reparto' },
      { ...stored, location: '00001 Example' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.({ ...incoming, location: '00000 Example' }, stored)).toBe(false);
    // A scan stored with its office's code before the town loses the code in place.
    expect(policy?.matches?.({ ...stored, location: 'Example (Plataforma)' }, incoming)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Example' }, { ...stored, location: '00001 Example' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Example' }, { ...stored, location: '00001 Another' })).toBe(false);
  });

  it('lets a Correos Express scan stored as a neutral update take its recognized label', () => {
    expect(sameInstantIdentityPolicy('correos-express')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('correos-express', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['correos-express'], requireProviderCode: false, matchEachScan: true });
    const stored = { stage: 'in_transit', description: 'Tracking update', location: 'EXAMPLE TOWN', providerCode: '' };
    const incoming = { ...stored, stage: 'exception', description: 'EN GESTIÓN' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [{ ...stored, location: 'ANOTHER TOWN' }, { ...stored, description: 'EN REPARTO' }]) {
      expect(policy?.matches?.(incoming, different)).toBe(false);
    }
    expect(policy?.matches?.({ ...incoming, description: 'NEW LABEL' }, stored)).toBe(false);
  });
  it('lets a FedEx scan from the API or the tracking page take over the row the other stored at its instant, by stage, or by wall clock', () => {
    expect(sameInstantIdentityPolicy('fedex')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('fedex', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['fedex'], matchWallClock: true });
    const page = { stage: 'in_transit', description: 'Departed FedEx location', location: 'KOELN, DE', providerCode: '' };
    expect(policy?.matches?.({ ...page, description: 'Left FedEx origin facility', location: 'KOELN, DE, DE' }, page)).toBe(true);
    expect(policy?.matches?.({ ...page, stage: 'delivered', description: 'Delivered' }, page)).toBe(false);
  });

  it('lets a scan in the town of an office of exchange take over the row stored with the office\'s code, whichever carrier it is', () => {
    for (const source of ['korea-post', 'four-px', 'uniuni', 'unknown']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true })!;
      const stored = { stage: 'in_transit', description: 'Departed from the office of exchange', location: 'DEFRAA', providerCode: 'A1' };
      const incoming = { ...stored, location: 'Frankfurt am Main, DE' };
      expect(policy.matches!(incoming, stored), source).toBe(true);
      expect(policy.matches!({ ...incoming, description: 'Arrived', providerCode: 'B2' }, stored), source).toBe(false);
      expect(policy.matches!({ ...incoming, description: 'Arrived', location: 'Paris, FR', providerCode: 'B2' }, stored), source).toBe(false);
    }
  });

  it('lets a scan take over the row stored with its step as its place, in the row\'s words or the step\'s', () => {
    for (const source of ['china-post', 'yanwen', 'unknown']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true })!;
      const stored = { stage: 'in_transit', description: 'Arrival', location: 'Arrived 澳大利亚 Import declaration in progress', providerCode: 'A1' };
      const incoming = { ...stored, location: 'US' };
      expect(policy.matches!(incoming, stored), source).toBe(true);
      expect(policy.matches!({ ...incoming, description: 'Import declaration in progress' }, stored), source).toBe(true);
      expect(policy.matches!({ ...incoming, location: '' }, stored), source).toBe(true);
      expect(policy.matches!({ ...incoming, location: 'Australia' }, stored), source).toBe(true);
      expect(policy.matches!({ ...incoming, location: 'Sample Town' }, stored), source).toBe(false);
      expect(policy.matches!({ ...incoming, description: 'Departure' }, stored), source).toBe(false);
      expect(policy.matches!({ ...incoming, providerCode: 'B2' }, stored), source).toBe(false);
      expect(policy.matches!(incoming, { ...stored, location: 'Example Town' }), source).toBe(false);
    }
  });

  it('lets a scan in the town of a J&T Express Germany site, or without a place, take over the row stored with the site\'s code', () => {
    for (const source of ['js-express', 'ydh', 'prd', 'shouwu']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true })!;
      const stored = { stage: 'in_transit', description: '【Sampletown】Die Sendung ist bei【C.BAW000】 angekommen.', location: 'C.BAW000', providerCode: 'A1' };
      expect(policy.matches!({ ...stored, location: 'Sampletown, DE' }, stored), source).toBe(true);
      expect(policy.matches!({ ...stored, location: '' }, stored), source).toBe(true);
      expect(policy.matches!({ ...stored, location: 'Sampletown, DE', description: 'Other words', providerCode: 'B2' }, stored), source).toBe(false);
    }
  });

  it('lets a scan at a J&T Express Australia depot, without a place, or in a shipper site\'s city take over the row stored with the code', () => {
    for (const source of ['yanwen', 'yunexpress']) {
      const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true })!;
      const stored = { stage: 'out_for_delivery', description: 'Your parcel is out for delivery.', location: 'D.MEL000', providerCode: '' };
      expect(policy.matches!({ ...stored, location: '' }, stored), source).toBe(true);
      expect(policy.matches!({ ...stored, location: 'Brisbane, AU' }, { ...stored, location: 'BNE.VIP' }), source).toBe(true);
      expect(policy.matches!({ ...stored, location: '', description: 'Your parcel has been delivered.' }, stored), source).toBe(false);
    }
  });

  it('lets a USPS scan whose delivery window or transit forecast USPS rewrote take over its row, and a place-less one by wall clock', () => {
    expect(sameInstantIdentityPolicy('usps')).toBeUndefined();
    const policy = sameInstantIdentityPolicy('usps', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['usps', 'epost-global'], matchEachScan: true, matchWallClock: true });
    const round = { stage: 'out_for_delivery', description: 'Out for Delivery, Expected Delivery by 9:00pm', location: 'EXAMPLE CITY, CA 00000', providerCode: '' };
    for (const description of ['Out for Delivery, Expected Delivery Between 1:15pm and 4:15pm', 'Out for Delivery']) {
      expect(policy?.matches?.({ ...round, description }, round)).toBe(true);
    }
    expect(policy?.matches?.({ ...round, location: 'OTHER CITY, CA 00000' }, round)).toBe(false);
    const step = { stage: 'in_transit', description: 'In Transit, Arriving On Time', location: '', providerCode: '' };
    expect(policy?.matches?.({ ...step, description: 'In Transit to Next Facility' }, step)).toBe(true);
    expect(policy?.matches?.({ ...step, description: 'In Transit, Arriving Late' }, step)).toBe(true);
    for (const description of ['Arrived at USPS Regional Facility', 'Departed USPS Facility', '']) {
      expect(policy?.matches?.({ ...step, description }, step)).toBe(false);
    }
    // ePost Global relays USPS's airline scans in the event codes' words.
    const flight = { stage: 'in_transit', description: 'Departed', location: 'EXAMPLE CITY, UNITED STATES', providerCode: '' };
    const relayed = { ...flight, description: 'ORIGIN AIRLINE CARRIER DEPARTED/UPLIFT', location: 'Example City, US', providerCode: 'AT' };
    expect(policy?.matches?.(flight, relayed)).toBe(true);
    expect(policy?.matches?.({ ...flight, description: 'Arrived' }, { ...relayed, description: 'ACCEPTED BY ORIGIN AIRLINE CARRIER', providerCode: 'AP' }))
      .toBe(true);
    expect(policy?.matches?.({ ...flight, description: 'Arrived' }, relayed)).toBe(false);
    expect(policy?.matches?.({ ...flight, location: 'OTHER CITY, UNITED STATES' }, relayed)).toBe(false);
    expect(policy?.matches?.({ ...flight, location: '' }, { ...relayed, location: '' })).toBe(false);
    // Its own scans still need the same place.
    expect(policy?.matches?.(flight, { ...flight, location: 'EXAMPLE CITY, IL 00000' })).toBe(false);
    // A departure USPS re-dates up to a day on.
    expect(policy?.redatedScans?.withinHours).toBe(24);
    for (const description of ['Departed USPS Facility', 'Departed USPS Regional Facility', 'Departed Post Office']) {
      expect(policy?.redatedScans?.scan({ ...step, description })).toBe(true);
    }
    for (const description of ['Arrived at USPS Regional Facility', 'In Transit to Next Facility', '']) {
      expect(policy?.redatedScans?.scan({ ...step, description })).toBe(false);
    }
    expect(sameInstantIdentityPolicy('fedex', { supportsScanMatching: true })?.redatedScans).toBeUndefined();
  });

  it('keeps UPS disabled for apps that cannot check scan evidence', () => {
    expect(sameInstantIdentityPolicy('ups')).toBeUndefined();
    expect(sameInstantIdentityPolicy('ups', { supportsScanMatching: false })).toBeUndefined();
  });

  it("matches Chronopost's preparation scan a provider's copy was stored with the sender as its place", () => {
    const policy = sameInstantIdentityPolicy('unknown', { supportsScanMatching: true });
    const stored = { stage: 'registered', description: "Colis en cours de préparation chez l'expéditeur", location: 'EXAMPLE SHOP SARL', providerCode: '' };
    expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'Example Town' }, stored)).toBe(false);
    const sorted = { ...stored, stage: 'accepted', description: "Tri effectué dans l'agence de départ" };
    expect(policy?.matches?.({ ...sorted, location: '' }, sorted)).toBe(false);
  });

  it.each([
    ['CC_IM_START', 'in_transit', 'customs'],
    ['CC_EX_START', 'customs', 'in_transit'],
    ['CC_HO_IN_SUCCESS', 'in_transit', 'customs'],
    ['PU_PICKUP_SUCCESS', 'in_transit', 'accepted'],
    ['GTMS_STA_SIGNED', 'out_for_delivery', 'ready_for_pickup'],
    ['GTMS_DO_DEPART', 'ready_for_pickup', 'out_for_delivery'],
  ])('reconciles Cainiao %s stage corrections only with matching scan evidence', (providerCode, oldStage, stage) => {
    const policy = sameInstantIdentityPolicy('aliexpress', { supportsScanMatching: true });
    const stored = { stage: oldStage, description: 'Synthetic scan', location: '', providerCode: providerCode };
    const incoming = { ...stored, stage: stage };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: 'Example City' }, {
      ...stored, description: '[Example City] Synthetic scan',
    })).toBe(true);
    for (const different of [
      { ...stored, providerCode: '' }, { ...stored, providerCode: 'NEW_CODE' },
      { ...stored, location: 'Another City' }, { ...stored, description: 'Different scan' },
      { ...stored, stage: 'delivered' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    expect(policy?.matches?.(stored, incoming)).toBe(false);
  });

  it('matches UPS location enrichment only with unchanged wording and a known stage', () => {
    const policy = sameInstantIdentityPolicy('ups', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['ups'], matchWallClock: true });
    const stored = { stage: 'accepted', description: 'Package collected', location: '', providerCode: '' };
    const incoming = { ...stored, description: 'PACKAGE  COLLECTED', location: 'Example City, France' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(stored, incoming)).toBe(true);
    expect(policy?.matches?.(incoming, incoming)).toBe(true);
    for (const different of [
      { ...stored, description: 'Package departed' },
      { ...stored, stage: 'in_transit' },
      { ...stored, location: 'Another City, France' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    for (const stage of ['', 'unknown']) {
      expect(policy?.matches?.({ ...incoming, stage }, { ...stored, stage })).toBe(false);
    }
    expect(policy?.matches?.({ ...incoming, description: '' }, { ...stored, description: '' })).toBe(false);
  });

  it('matches a UPS scan stored escaped and staged by its wording, before its code was kept', () => {
    const policy = sameInstantIdentityPolicy('ups', { supportsScanMatching: true });
    const stored = {
      stage: 'exception', description: 'We&#39;re sorry this package may experience a temporary delay.',
      location: 'EXAMPLE CITY, US', providerCode: '',
    };
    const incoming = { ...stored, stage: 'in_transit', description: "We're sorry this package may experience a temporary delay.", providerCode: 'Q5' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, providerCode: 'Q5' })).toBe(true);
    for (const different of [
      { ...stored, providerCode: 'AR' },
      { ...stored, description: 'We&#39;re sorry, the receiver was not available.' },
      { ...stored, location: 'ANOTHER CITY, US' },
    ]) expect(policy?.matches?.(incoming, different)).toBe(false);
    // Results decode every carrier's words, so a scan without its code has the row's own words and place, whatever its stage.
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, { ...stored, description: incoming.description })).toBe(false);
  });
});
