# Ybd Express

Ybd Express (邮必达, 宁波邮必达供应链有限公司) is a Ningbo forwarder. The adapter reads the lookup of
the rtb56 tenant its site linked, which answers ParcelPanel's sample, a JCEX waybill, with the
line's scans and the delivering network's.

## How it works

1. `direct`: Ybd's site, ybdexpress.com, is parked now. Its
   [archived homepage](https://web.archive.org/web/20211118034815/http://www.ybdexpress.com/) links
   the login and registration pages of `http://ybd.rtb56.com`, a tenant of the rtb56 platform, and
   gives it as its online order address. The tenant's login is titled 邮必达订单管理系统 (Ybd order
   management system). It answers the platform's `GET /webservice/Service.ashx` lookup without a
   cookie or account. The adapter sends the same request as [YYpost's](../yypost/README.md),
   through the module the platform's adapters share, with no referring page: the platform answers
   a bare `null` to one. The host answers plain HTTP only.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema failure,
  a bare `null` or any other refusal is inconclusive. Redirects, 404s and browser checks are never
  read as a missing parcel.
- Recognition makes the same lookup.

## Notes

- ParcelPanel's sample is a JCEX waybill: JCEX's own tracker answers it too, with the same
  merchant reference. Detection leaves it to JCEX, a declared gap, and the adapter answers when Ybd
  Express is chosen.
- Every row states its `gmt_offset` and gets its instant. The line's own rows state `+08:00`, at
  the airport in Canada too; Canada Post's copies state their place's.
- The line's rows carry a code and English and Chinese wording; Canada Post's carry English alone.
  The stage comes from the English: [statuses.json](statuses.json), then the shared rules.
- `channel_hawbcode` is the delivering network's number, which becomes `delivery_tracking_number`.
  On a parcel for Canada, sixteen digits with their GS1 check digit are Canada Post's.
- Who signed is `signed_by` once the parcel is delivered. The merchant's order reference and the
  proof-of-delivery link are not read.

## Limitations

No ETA, weight or service. Ybd's own numbers have not been seen, so the adapter asks the tenant for
any number of 6 to 40 letters and digits.

## Numbers

The one sample is JCEX's, so no rule offers Ybd Express.

## Links

The tracker is HTTP only and the site that linked it is gone, so the catalog opens no carrier page.

## Testing

`npm run test:carriers:live -- carriers/ybdexpress` tracks the public sample, or the number in
`YBDEXPRESS_TRACKING_NUMBER`, and checks that an invented number, or the one in
`YBDEXPRESS_UNKNOWN_NUMBER`, reads as not found.
