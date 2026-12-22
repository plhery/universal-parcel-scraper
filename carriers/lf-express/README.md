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

- The server offers HTTP/2 and refuses requests sent over it, so the adapter asks over HTTP/1.1.
- The server answers an unknown number with the platform's own reply, and a found record is read
  in the layout the platform's other servers give. The status map holds the wordings its public
  sample's rows give, from collection in Canada to the handover to YTO in China.
- Its page shows `STATE` 3 as delivered (送达！) with the delivery time in `ADATE`, while the rows end
  at the handover to YTO, so the record reads as delivered at that state.
- The record comes back in UTF-8 although the server's pages are GB2312; a reply that is not UTF-8
  is read as GB.
- Rows keep their wall clocks with no instant, as the record names no zone.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is
  asked.
- The record names YTO's line (圆通专线) and its number in `NUMBER_T`, but YTO's rules do not take
  that number, so no delivery carrier is named.
- No delivery estimate.

## Numbers

The one public number, the test number Kuaidi100 lists, is LF and nine digits, a shape GLS Italy's
numbers share, so there is no rule. Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill.

## Testing

Run `npm run test:carriers:live -- carriers/lf-express`. It asks for the public sample and a made-up
number unless `LF_EXPRESS_TRACKING_NUMBER` or `LF_EXPRESS_UNKNOWN_NUMBER` is set outside the repository.
