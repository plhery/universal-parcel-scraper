# DEX-I

DEX-I parcels are tracked on its own tracker.

DEX-I (递壹时国际物流, Destinations Express) is a Guangzhou forwarder carrying parcels from mainland China to
Singapore and Malaysia, and door to door to Hong Kong, Macau and Taiwan; Taobao offers it for consolidated
orders to Singapore and Malaysia. 17TRACK lists it as DEX. It has no bare "DEX" alias, since
[DEX Pakistan](../dex-pk/README.md) goes by DEX too.

## Numbers

Its site gives no number layout and no public page shows a DEX-I number, so there is no rule.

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

- Scans carry no codes, so the shared wording rules stage them. The signed-for flag sets the parcel
  delivered; the other flags leave the stage to the scans.
- A scan's time without an offset is kept as a wall clock, as the page shows it.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers DEX-I.

## Links

The tracking page opens numbers from its `trackingNums` parameter.

## Testing

Set `DEX_I_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/dex-i`. The not-found check asks an invented number, or
`DEX_I_UNKNOWN_NUMBER` when set.
