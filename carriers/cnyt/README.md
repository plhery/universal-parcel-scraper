# CNYT

Tracks waybills of CNYT (菜鸟运通, 深圳市菜鸟运通国际货运代理有限公司), a Shenzhen forwarder that ships express
(EMS, DHL, UPS, TNT, FedEx, Aramex) and China Post and Hong Kong post parcels. Its site, cainiaoyuntong.com, links its
tracker. It is not Cainiao, Alibaba's logistics network.

## How it works

CNYT runs a tenant of the LinkL (领科) logistics system at `cnyt.linkl.com.cn`, read by the shared reader in
[`linkl.ts`](../chijie-cross-border/linkl.ts), which [Chijie Cross-border](../chijie-cross-border/README.md) also uses.

1. `direct`: `GET /api/whosyourdaddy` answers a session key, then `POST /api/lmsservice/lmsWaybill/queryTracks` sends
   the sealed query for the waybill and transfer number kinds; the reply's results are opened with the session key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first gets half of the
   budget.

No account, cookie, CAPTCHA or browser is needed.

## Notes

- An entry with no waybill and no rows is the system's answer for a number it holds no waybill under, read as not
  found. A waybill is read only when it names the number asked as its own or as its transfer number.
- Row times are epoch milliseconds, so rows carry their instant. The waybill's state 200 (delivered) and 230
  (exception) outrank the rows.

## Limitations

- No CNYT waybill has been seen found under a public number: the found reply is read in the layout the tracking page's
  script reads. The live check covers the route and its not-found answer.
- The delivering carrier behind a transfer number is not named, so its number is handed on without one.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier. The adapter takes
5 to 40 letters, digits and hyphens.

## Links

`cnyt.linkl.com.cn/tracking/result.html?nos=<number>` opens one shipment: the tracker's search builds it.

## Testing

Set `CNYT_TRACKING_NUMBER` (and `CNYT_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/cnyt`.
