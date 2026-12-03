# HKD Express

Tracks shipments of HKD Express (昊坤达国际物流), a Qingdao forwarder founded in 2002 and an agent of
the express integrators, with a Sydney branch for its Australia and New Zealand line. Its site is
hkdexpress.net.

## How it works

The site's tracking page asks a GInfo (Emmis) server under `www.hkdexpress.net/tracking-api/`, over
HTTPS, read by the shared client in [ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `tracking-api/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>`, with the
   tracking page as the referring page. A found waybill comes back as its summary and rows;
   `-102` is the answer for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- No HKD Express parcel has been seen. The server answers an unknown number with the platform's own
  reply, and a found record is read in the layout the platform's other servers give. Its own
  wordings have not been seen, so the status map holds none: the shared wording rules stage the
  rows they read, and the rest keep no stage.
- The server's pages are GB2312, so its replies are read as GB.
- Rows keep their wall clocks with no instant, as the record names no zone.
- Cloudflare fronts the server; a challenge page is read as one, never as not found.

## Limitations

- No number shape is known, so any waybill of eight to thirty letters and digits with a digit is
  asked, and no delivery carrier is named.
- No delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill.

## Testing

Set `HKD_EXPRESS_TRACKING_NUMBER` (and `HKD_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/hkd-express`.
