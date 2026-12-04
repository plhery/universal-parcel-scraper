# AAIEX

AAIEX (AAIEX国际物流) is the brand of 湖州美航国际货运代理有限公司, a Huzhou forwarder of express lines to the
United States, Europe, the United Kingdom and Australia. Its site is www.aaiex.com.

## How it works

The site's tracking page asks the company's GInfo (Emmis) server on the same host, read by the shared client in
[ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>` over HTTPS, with the
   tracking page as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- The tracking page itself asks the server's JSON form of the record (`cp=6500&ntype=10000`), which also matches
  a customer's reference and so answers short or guessed numbers with other customers' parcels. The adapter
  asks the platform's record instead and reads it only when its waybill is the whole number asked.
- No AAIEX parcel has been seen. The server answers an unknown number with the platform's own reply, and a found
  record is read in the layout the platform's other servers give. Its own wordings have not been seen, so the
  status map holds none: the shared wording rules stage the rows they read, and the rest keep no stage.
- The server's pages are GB2312, so its replies are read as GB.
- Rows keep their wall clocks with no instant, as the record names no zone.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is asked, and no
  delivery carrier is named.
- No delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill, and the site's `tracking` page with
the number in `tracknum`, the link its share button gives, reads as an AAIEX link.

## Testing

Set `AAIEX_TRACKING_NUMBER` (and `AAIEX_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/aaiex`.
