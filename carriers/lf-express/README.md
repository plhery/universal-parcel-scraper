# LF Express

LF Express (龙枫速递, 加拿大龙枫速递) is a Canadian forwarder of cross-border shopping parcels to China. Its site is lf-express.com.

## How it works

Its tracking server at `www.lf-express.com` is a GInfo (Emmis) server, read by
the shared client in [ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>`, with the site
   as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- The server answers an unknown number with the platform's own reply, and a found record is read
  in the layout the platform's other servers give. The status map holds none of its own wordings:
  the shared wording rules stage the rows they read, and the rest keep no stage.
- The server's pages are GB2312, so its replies are read as GB.
- Rows keep their wall clocks with no instant, as the record names no zone.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is
  asked, and no delivery carrier is named.
- No delivery estimate.

## Numbers

The one public number, the test number Kuaidi100 lists, is LF and nine digits, a shape GLS Italy's
numbers share, so there is no rule. Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill.

## Testing

Set `LF_EXPRESS_TRACKING_NUMBER` (and `LF_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/lf-express`.
