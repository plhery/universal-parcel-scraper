# DEX-I

DEX-I parcels are tracked on its own tracker.

DEX-I (递壹时国际物流, Destinations Express) is a Guangzhou forwarder carrying parcels from mainland China to
Singapore and Malaysia, and door to door to Hong Kong, Macau and Taiwan; Taobao offers it for consolidated
orders to Singapore and Malaysia. 17TRACK lists it as DEX. It has no bare "DEX" alias, since
[DEX Pakistan](../dex-pk/README.md) goes by DEX too.

## Numbers

Its site gives no number layout. Customers' reviews on TrackingMore quote two numbers: WM and eleven digits,
and eleven digits. La Poste and many other carriers share those shapes, so there is no rule.

## How it works

The tracking page posts a JSON array of up to ten numbers to
`api.dex-i.com/api/f/logistics-management/tracking/list` without a session or CAPTCHA, and the service answers
a row per number it holds: its status and place, four progress flags (picked up, in transit, delivered,
signed for) and the scans with their time, wording and place. The adapter posts the number alone. A lookup
that fails to reach the tracker or hangs gets one more try.

- An empty array is a number the service does not hold: not found.
- A row without scans has no history yet. A reply without a row for the number is inconclusive. HTTP 429 is a
  rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Scans carry no codes, only DEX-I's own Chinese wordings. Its map stages the wordings its replies show and
  the shared rules read the rest. The signed-for flag sets the parcel delivered; the other flags leave the
  stage to the scans.
- The map leaves two wordings without a stage. An estimated arrival (预计到达) is written while the container
  is at sea or in port and moves nothing. "Returned to the sender" (退回发货人) appears at the Guangzhou
  warehouse before its receipt scan on a parcel then shipped and delivered, so it does not show a return.
- The replies state their times in UTC with `Z`, so they are instants. A time without an offset would be kept
  as a wall clock, as the page shows it.
- Hubs are named by codes such as CHX, SZB and PAH, kept as the scans' places.

## Links

The tracking page opens numbers from its `trackingNums` parameter.

## Testing

Set `DEX_I_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/dex-i`. The not-found check asks an invented number, or
`DEX_I_UNKNOWN_NUMBER` when set.
