# Chijie Cross-border

Tracks waybills of Chijie Cross-border (驰捷跨境, 驰捷跨境电商物流（江西）有限公司), a Jiangxi forwarder that ships
express (DHL, UPS, FedEx, TNT, including duty-paid channels), air and sea freight and overseas-warehouse fulfilment for
cross-border sellers. Its site is cjk56.com, whose parcel query opens its tracker.

## How it works

Chijie runs a tenant of the LinkL (领科) logistics system at `cjkj.linkl.com.cn`. Its page
`tracking/result.html?nos=<number>` makes the two requests the adapter makes:

1. `direct`: `GET /api/whosyourdaddy` answers a session key, AES-128-ECB encrypted under a key sent beside it. Then
   `POST /api/lmsservice/lmsWaybill/queryTracks` with `{"noTypes": [0, 2], "nos": [number]}` encrypted under the
   session key; the reply's `data` is the results encrypted the same way, as base64 of gzip of JSON.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first gets half of the
   budget.

No account, cookie, CAPTCHA or browser is needed. The header `appType: TRACKING-PC` is sent as the page sends it.

The request, the reply's checks and the reading of the results are the system's, in [`linkl.ts`](linkl.ts), which
[CNYT](../cnyt/README.md) also uses.

## Notes

- The page also asks by customer reference (1) and 17TRACK number (12). The adapter asks by waybill (0) and transfer
  number (2) only, and reads a waybill only when it names the number asked as one of these two, so a match on someone's
  reference never stands for the parcel.
- An entry with no waybill and no rows is the system's answer for a number it holds no waybill under, read as not
  found. Rows without their waybill, any `code` but 0 and a reply the key does not open are unfinished lookups.
- Row times are epoch milliseconds, so rows carry their instant. The waybill's state 200 (delivered) and 230
  (exception), the two the page marks, outrank the rows; otherwise rows are staged by those codes and then the shared
  wording rules.
- The tenant's other systems (last-mile, air and sea consolidation) are not enabled in its configuration, so only the
  waybill lookup is asked.
- `trackNo` is the transfer number the page also searches by, which the delivering carrier tracks. It is handed on
  unless it is the number asked or the waybill's own.

## Limitations

- No Chijie waybill has been seen found under a public number: the found reply is read in the layout the tracking
  page's script reads. The live check covers the route and its not-found answer.
- The delivering carrier behind a transfer number is not named, so its number is handed on without one.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

`cjkj.linkl.com.cn/tracking/result.html?nos=<number>` opens one shipment: the site's parcel query builds it.

## Testing

Set `CHIJIE_CROSS_BORDER_TRACKING_NUMBER` (and `CHIJIE_CROSS_BORDER_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/chijie-cross-border`.
