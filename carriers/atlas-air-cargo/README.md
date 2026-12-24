# Atlas Air Cargo

Atlas Air Cargo shipments are tracked on Atlas Air's tracker, by air waybill.

Atlas Air, from Purchase, New York, flies freighters for airlines, forwarders and its own cargo customers. Its
tracker on jumpseat.atlasair.com also serves [Polar Air Cargo](../polar-air-cargo/README.md), whose carrier
uses this adapter.

## Numbers

An air waybill is a prefix, 369 for Atlas Air or 403 for Polar Air Cargo, and an eight-digit serial whose last
digit is the first seven's remainder by seven. The adapter takes either prefix, since the tracker answers both,
and refuses a bare serial or another airline's prefix. The corpus holds a master air waybill from public code,
which the tracker holds with its booking alone.
Detection suggests Atlas Air Cargo first, at low confidence, for eleven digits from 369 or 403 whose waybill check digit
passes, and recognition asks its tracker: other carriers' eleven digits can look the same.

## How it works

1. `direct`: one `GET https://jumpseat.atlasair.com/tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo?prfx={prefix}&serial={serial}`,
   as the tracker's page asks it. It needs no cookie, key, CAPTCHA or browser.
2. `retry`: one more try when a request fails to reach the service or hangs. The first try gets half of the
   budget.

The JSON reply gives the waybill, its origin, destination and pieces, the booked flights and the statuses by
Cargo-IMP code, each with its flight or truck, leg, pieces and time.

- A null waybill with no rows is not found.
- A waybill with booked flights alone has no history yet.
- A reply for another waybill is inconclusive. HTTP 429 is a rate limit, and another HTTP answer, including the
  error 500 the service gives a request without a serial, an unavailable service.

## Notes

- Times carry no offset, so each status keeps its station's wall clock in `local_time`. The reply groups its
  rows by code, so the adapter orders them by those clocks. Across the date line a departure can sort after
  the next station's arrival.
- A station can stamp an arrival after the pickup notice it led to, so the furthest stage leads rather than the
  newest.
- Booked flights are no scans. A hand-over from another airline right after the acceptance at the waybill's
  origin repeats the acceptance, and the page leaves it out too. A repeated row is kept once.
- A pickup notice or delivery at a station other than the waybill's destination is a step on the way. A
  waybill delivered in parts is delivered once its delivered pieces reach its total; each part's share of the
  pieces stays in its wording.
- The weight is the waybill's, in the kilograms the page's tables state. The country of destination is read
  from its airport when that airport's clock belongs to one country.
- The trucking companies, their addresses and remarks, unit load devices and house waybill counts are not read.
- The public waybill has no status, so the found reply is synthetic, in the layout and field order of the
  service's replies.

## Links

The tracker's page opens a waybill from `?pe={prefix}&se={serial}`, which one number template cannot write,
and a link rule reads only one value.

## Testing

Set `ATLAS_AIR_CARGO_TRACKING_NUMBER` or `POLAR_AIR_CARGO_TRACKING_NUMBER` outside the repository for a found
waybill and run `npm run test:carriers:live -- carriers/atlas-air-cargo`. The not-found check asks a valid
waybill the service does not hold, or `ATLAS_AIR_CARGO_UNKNOWN_NUMBER` when set.
