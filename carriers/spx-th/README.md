# SPX Express Thailand

SPX Express Thailand is Shopee's delivery network in Thailand. It collects from sellers in
Thailand, carries Shopee's parcels from overseas sellers through its warehouses abroad and
Thai customs, and delivers to the door. Tracked through the lookup its tracker makes, with the
parser [SPX Express Indonesia](../spx-id/README.md) shares with the other Southeast Asian
networks. `spx-ph` and `spx-br` cover the Philippine and Brazilian networks.

## How it works

1. `direct`: one `GET https://spx.co.th/shipment/order/open/order/get_order_info` with
   `spx_tn={number}&language_code=th`, as the tracker sends it. It needs no cookie, token,
   signature or browser. The JSON reply has the parcel's scans, newest first.

- An unknown SPXTH number is HTTP 200 with a non-zero `retcode` whose message says the order
  index found none (`find [0]`); that is not found. The lookup finds domestic parcels by their
  Shopee numbers too, but parcels from abroad only by their SPXTH number, so for a Shopee number
  that answer is inconclusive (`portal_not_found`). A message saying the order has no scans is
  no history; other failures are inconclusive. A 404 or a redirect is a moved route, and a web
  page in place of the JSON is a gateway's check.
- Recognition makes the same lookup. It confirms a Shopee number the tracker finds, but leaves
  one it misses unanswered: that miss cannot tell an unknown number from a parcel from abroad,
  found only by its SPXTH number. An SPXTH number needs no recognition.
- The reply must name the number asked. A reply to an SPXTH number for a parcel from abroad
  names only its Shopee number, so it is accepted when that number has Thailand's layout; an
  order SPX ships on its own names both of its numbers.

## Notes

- Each scan's `actual_time` is Unix seconds, so every scan is an exact instant. Parcels from
  abroad are scanned in other zones, so no wall clock is derived.
- `th` is the page's own language. Its lines name no one. Scans without a line keep their
  English tracking name.
- Rows flagged hidden, which the page leaves out, are mostly SPX's bookkeeping and are left out
  too. A pickup that collected nothing, import clearance, the arrival at the last-mile hub and
  a return's way back are kept: no row the page shows stands for them, and a return's first
  shown row comes days after the parcel turned back.
- Scans keep the place the reply gives, except the line-haul end, which names the place the truck
  left. A station or a sorting centre is told by its district, which the station's name or the
  scan's line gives, not by SPX's code. Only scans at SPX's warehouses, forwarders, ports, hubs and sorting centres keep its
  coordinates: a pickup's or a delivery's are a person's. Facility addresses, references and the
  drivers who collect standalone orders from their senders (`driver_infos`) are not kept. The
  `operator` of a round or a delivery, where the reply gives one, is the courier.
- Tracking codes give the stages. The arrival at Thai customs, worded as an inspection, is
  customs. Assigning a driver is still in transit. A return's scans are the return leg, an
  exception until the seller has the parcel.
- The reply names no country. The network delivers in Thailand alone, which is the destination except on a
  return ([homeDestination.ts](../../places/homeDestination.ts)).

## Limitations

- Shopee numbers of parcels from abroad are not found by themselves, so enabled providers
  answer them.
- No weight or delivery partner. Shopee's parcels have no delivery estimate, only the orders SPX
  ships on its own.

## Numbers

Marketplace parcels carry SPXTH followed by eleven digits and a final digit or letter. The
tracker pairs each with an SLS number, TH followed by twelve digits and usually a final digit
or letter. The SPXTH prefix names this network, so its rule has high confidence. The
low-confidence rule suggests SPX Express Thailand for the SLS layout, whose TH prefix alone
does not rule out other senders, so recognition asks the tracker. Flash Express numbers also
start with TH but mix letters into the middle, so the two rules do not overlap.

## Links

`spx.co.th/track?{number}`, with the number as the whole query string, is the address the
tracker's search builds, under `/m` on phones, and archived lookups use.

## Testing

`npm run test:carriers:live -- carriers/spx-th`, with `SPX_TH_TRACKING_NUMBER` and optionally
`SPX_TH_UNKNOWN_NUMBER`, an SPXTH number, set outside the repository.
