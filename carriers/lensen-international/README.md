# Lensen International

Tracks waybills of Lensen International (联昇国际, Shenzhen Lensen International Freight Forwarding Co., Ltd), a
Shenzhen forwarder that ships international express (DHL, UPS, FedEx, Hong Kong express) and air and sea freight. Its
site is lensenair.com, served over plain HTTP behind a cookie check.

## How it works

Lensen runs a tenant of the LinkL (领科) logistics system at `ls.linkl.com.cn`, read by the shared reader in
[`linkl.ts`](../chijie-cross-border/linkl.ts), which [Chijie Cross-border](../chijie-cross-border/README.md) and
[CNYT](../cnyt/README.md) also use.

1. `direct`: `GET /api/whosyourdaddy` answers a session key, then `POST /api/lmsservice/lmsWaybill/queryTracks` sends
   the sealed query for the waybill and transfer number kinds; the reply's results are opened with the session key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first gets half of the
   budget.

No account, cookie, CAPTCHA or browser is needed.

## Notes

- The tenant's sign-in page shows the LENSEN 联昇国际 logo, and the tenant's sign-in configuration sends customers
  back to lensenair.com. The firm's site has no parcel query of its own.
- An entry with no waybill and no rows is the system's answer for a number it holds no waybill under, read as not
  found. A waybill is read only when it names the number asked as its own or as its transfer number.
- Row times are epoch milliseconds, so rows carry their instant. The waybill's state 200 (delivered) and 230
  (exception) outrank the rows.

## Limitations

- No Lensen waybill has been seen found under a public number: the found reply is read in the layout the tracking
  page's script reads. The live check covers the route and its not-found answer.
- The delivering carrier behind a transfer number is not named, so its number is handed on without one.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier. The adapter takes
5 to 40 letters, digits and hyphens.

## Links

`ls.linkl.com.cn/tracking/result.html?nos=<number>` opens one shipment: the tracker's search builds it.

## Testing

Set `LENSEN_INTERNATIONAL_TRACKING_NUMBER` (and `LENSEN_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/lensen-international`.
