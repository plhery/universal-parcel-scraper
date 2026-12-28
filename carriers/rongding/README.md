# Rongding Supply Chain

Rongding Supply Chain (容鼎供应链, 杭州容鼎供应链管理有限公司) is a Hangzhou forwarder running
small-parcel lines from China to the United States and Europe, handing parcels to local carriers.
Its site is rundingsupply.com. The adapter reads its tracker's own lookup for numbers of RD, ten
digits and HM.

## How it works

1. `direct`: the site's 物流查询 page links to `http://xygyl.rtb56.com/track_query.aspx`, a tenant of
   the rtb56 platform. The page asks for a slider before it searches, but the tenant also answers
   the platform's `GET /webservice/Service.ashx` lookup without a cookie, account or slider. The
   adapter sends the same request as [YYpost's](../yypost/README.md), through the module the
   platform's adapters share, with no referring page: the tenant answers a bare `null` to one. The
   host answers plain HTTP only.
   The tenant is often too busy to look for a moment and asks for another try, so up to two more
   requests follow, two seconds apart, while the budget leaves time for an answer.
2. `retry`: one more read when the first fails to connect or hangs. Each request before it gets half
   of the time left.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema failure,
  a bare `null` or any other refusal is inconclusive. Redirects, 404s and browser checks are never
  read as a missing parcel.
- Recognition makes the same lookup.

## Notes

- The tenant is the one [Xingyou](../xingyou/README.md) named for its own waybills. Rongding's site
  links it, and it answers ParcelPanel's Rongding sample, so the adapter asks it for Rongding's
  layout only.
- Every row states its `gmt_offset` and gets its instant. The line's own rows state `+08:00`, those
  at the US gateway too: its staff in China type them on China's clock, as Torbon's and WCXEX's do.
  SwiftX's rows, which the tracker copies, state their hub's offset. The tracker orders scans by
  wall clock, so they are re-ordered by instant: SwiftX's label, made 17 seconds after the Shenzhen
  facility took the parcel in, moves above that scan.
- The line's rows carry a code and English and Chinese wording; SwiftX's carry English alone. The
  stage comes from the English: [statuses.json](statuses.json), then the shared rules. SwiftX's
  "Shipping Label Created" moves nothing. USPS's rows, copied on a line USPS delivers, carry English
  alone too; its acceptance takes the parcel over from the line, so it is in transit. Another US
  network's copied rows read the same way, its facility's receipt whatever code names the facility.
- On the European line, the rows from the gateway on state the offset of Central Europe, and the last
  mile's are Cainiao's steps with the courier's note after them, mostly the step again. They are read
  in the words Cainiao's own tracker shows: the step alone, or the note where the step is only "Carrier
  update". A parcel that last mile sends back up its line can start again, so it reads as a problem;
  the returned parcel's own row reads as its way back to the sender.
- `channel_hawbcode` is the delivering network's number, which becomes `delivery_tracking_number`.
  When it is SwiftX's by its own rule and `last_delivery_name` names no other network, the result
  names SwiftX.
- Who signed is `signed_by` once the parcel is delivered. The merchant's order reference and the
  proof-of-delivery link are not read.

## Limitations

No ETA, weight or service.

## Numbers

ParcelPanel's sample is RD, ten digits and HM, and the tracker answers it. It is one sample, so
the rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

The search link is the rtb56 tracker the site's 物流查询 page links, which asks for a slider before it
searches, and the help link the contact page on rundingsupply.com, both over plain HTTP as neither
host has valid HTTPS.

## Testing

`npm run test:carriers:live -- carriers/rongding` tracks the public sample, or the number in
`RONGDING_TRACKING_NUMBER`, and checks that an invented number, or the one in
`RONGDING_UNKNOWN_NUMBER`, reads as not found.
