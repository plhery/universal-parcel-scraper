# Juding International

Juding International (聚鼎国际, 聚鼎国际专线, 东莞市聚鼎物流有限公司) is a Dongguan cross-border e-commerce forwarder with its own lines to Taiwan. Its site is jd-168.com.

## How it works

Its tracking server at `www.jd-168.com` is a GInfo (Emmis) server, which answers over plain HTTP only, read by
the shared client in [ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>`, with the site
   as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- Its pages are GB2312, but the tracking server answers in UTF-8. The shared client reads a reply as
  UTF-8 whenever its bytes are, so a tenant whose server answers in GB keeps its own encoding.
- The rows up to the transfer centre are the line's own; the rest are T-CAT's scans with its office,
  in Traditional Chinese. The page shows `STATE` 3 as delivered, which the record follows.
- Rows keep their wall clocks with no instant, as the record names no zone.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- A single public waybill establishes no shape, so any waybill of eight to thirty letters and digits
  with a digit is asked. T-CAT's number in the record is not named as the delivery carrier's, since detection does
  not offer T-CAT for it.
- No delivery estimate.

## Numbers

The corpus holds the waybill Kuaidi100's carrier list gives as Juding's sample, whose reply is the
parser fixture. A single waybill establishes no shape, so there is no rule: detection never offers the carrier,
and parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill.

## Testing

Set `JUDING_INTERNATIONAL_TRACKING_NUMBER` (and `JUDING_INTERNATIONAL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/juding-international`.
