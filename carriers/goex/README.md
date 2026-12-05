# Shianda Express

Shianda Express (时安达速递, GOEX) is an Auckland courier of parcels from New Zealand to China; its site asks
senders to upload the recipient's identity card for Chinese customs. Its site is www.goex.co.nz.

## How it works

The site's tracking page asks the company's GInfo (Emmis) server on the same host, read by the shared client in
[ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>` over HTTPS, with the
   tracking page as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- The tracking page posts the number to the server's JSON form (`?EmsApiTrack` with `ntype=10000`), which gives
  the same `-102` for an unknown number. The adapter asks the platform's record instead and reads it only when its
  waybill is the whole number asked.
- No Shianda Express parcel has been seen. The server answers an unknown number with the platform's own reply,
  and a found record is read in the layout the platform's other servers give. Its own wordings have not been seen,
  so the status map holds none: the shared wording rules stage the rows they read, and the rest keep no stage.
- The server's pages are GB, so its replies are read as GB.
- Rows keep their wall clocks with no instant: the record names no zone, and a parcel's rows run from New
  Zealand to China.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is asked, and no
  delivery carrier is named.
- No delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill and reads as a Shianda Express link.

## Testing

Set `GOEX_TRACKING_NUMBER` (and optionally `GOEX_UNKNOWN_NUMBER`) outside the repository and run
`npm run test:carriers:live -- carriers/goex`.
