# Huiyangda International Logistics

Huiyangda (汇洋达国际物流, HYD) is a Shenzhen forwarder for cross-border e-commerce sellers on Amazon, Shopify and
other marketplaces, with dedicated lines to North America, Europe and Australia. Its site, szhydo.cn, links its
tracking page on `api.szhydo.cn`, which answers over HTTPS.

## How it works

1. `direct`: one `GET https://api.szhydo.cn/index/tracknumber/getTrackingByNos?nos={number}`, as the tracking
   page `index/tracknumber/track?nos={number}` sends it on load. It needs no cookie, key, CAPTCHA or
   browser.
2. `retry`: one more request after a network failure or a timeout. The first gets half of the
   budget.

- The tracker is [CTTYEX's](../cttyex/README.md) system, and the adapter reads it with CTTYEX's
  tracker and parser on this carrier's host: a JSON array with an item per number asked, holding the
  summary's status, the countries and the scans, newest first. The item must echo the whole number in
  capitals. An array encoded once more as a JSON string, as some of the system's trackers send a
  known number's, is decoded first.
- An unknown number is HTTP 200 with the status "查询不到" and no scans. Only that answer is not
  found. A redirect or a 404 is a moved route, a browser check in place of the reply is a challenge,
  and any other reply that is not the expected JSON is a schema failure.

## Notes

- The history after the order's registration is the system's script, not scans. The adapter holds it
  back as planned steps, as [CTTYEX's README](../cttyex/README.md#the-script) explains.
- Rows keep their wall clocks with no instant: the replies with scans do not say which clock their
  rows use. Rows are staged by the system's wording, as CTTYEX's map reads it, else by the shared
  wording rules; a row neither reads has no stage.
- The tracker can write the destination's town in lower case at the start of a last-mile row
  ("Arrive …, at the sorting and distribution center", "…, package is on the way"). The system's
  reader takes only a capitalised town for a place, so the adapter ([status.ts](status.ts)) takes a
  town in lower case when one of the system's wordings follows it; any other text stays whole.

## Limitations

- The found reply has the system's layout, which CTTYEX's and its other tenants' trackers show, and
  no fixture holds one of this host's: the tests read the system's layout from CTTYEX's. The live
  check covers the request and the not-found answer.
- No delivery estimate, weight, delivery partner or partner number.

## Numbers

A parcel the app tracked was numbered `HYD`, ten digits and two letters. 17TRACK reported it from
Huiyangda, and Huiyangda's tracker answered it. No public page shows a whole number, so the rule
offering Huiyangda for that layout is low and recognition asks its tracker. Other parcels reach it by
an explicit carrier, its tracking link or a universal provider's carrier name. The synthetic sample is
in [`numbers.json`](numbers.json), and the tests use made-up numbers.

## Links

Tracking links open the tracking page with the number as `nos`.

## Testing

Set `HUIYANGDA_TRACKING_NUMBER` (and `HUIYANGDA_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/huiyangda`.
