# Minxiang International

Tracks waybills of Minxiang International (民祥国际物流, 深圳市民祥国际物流有限公司, MAXON Logistics, MXL), a Shenzhen
forwarder for China–United States freight: sea lines (full and part loads), oversize cargo, US customs clearance, two US
warehouses, and truck and parcel delivery across the United States. Its site is mxlexp.com.

## How it works

Minxiang runs a tenant of the LinkL (领科) logistics system at `mx.linkl.com.cn`, read by the shared reader in
[`linkl.ts`](../chijie-cross-border/linkl.ts), which [Chijie Cross-border](../chijie-cross-border/README.md) and
[CNYT](../cnyt/README.md) also use.

1. `direct`: `GET /api/whosyourdaddy` answers a session key, then `POST /api/lmsservice/lmsWaybill/queryTracks` sends
   the sealed query for the waybill and transfer number kinds; the reply's results are opened with the session key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first gets half of the
   budget.

No account, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant's sign-in page shows the firm's logo (民祥国际, MINXIANG INTERNATIONAL). The site has no parcel query of
  its own.
- An entry with no waybill and no rows is the system's answer for a number it holds no waybill under, read as not
  found. A waybill is read only when it names the number asked as its own or as its transfer number.
- Row times are epoch milliseconds, so rows carry their instant. The waybill's state 200 (delivered) and 230
  (exception) outrank the rows.

## Limitations

- No Minxiang waybill has been seen found under a public number: the found reply is read in the layout the tracking
  page's script reads. The live check covers the route and its not-found answer.
- The delivering carrier behind a transfer number is not named, so its number is handed on without one.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier. The adapter takes
5 to 40 letters, digits and hyphens.

## Links

`mx.linkl.com.cn/tracking/result.html?nos=<number>` opens one shipment: the tracker's search builds it.

## Testing

Set `MINXIANG_INTERNATIONAL_TRACKING_NUMBER` (and `MINXIANG_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/minxiang-international`.
