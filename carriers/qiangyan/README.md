# Qiangyan International

Qiangyan International (QEP Express, 强焱国际, 上海强焱国际物流有限公司) is a Shanghai international express forwarder serving Jiangsu, Zhejiang and Anhui. Its sites are shqyexp.com and qepexp.com, both on the one server.

## How it works

Its tracking server at `www.shqyexp.com` is a GInfo (Emmis) server, which answers over plain HTTP only, read by
the shared client in [ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>`, with the site
   as the referring page. A found waybill comes back as its summary and rows; `-102` is the answer
   for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- No Qiangyan International parcel has been seen. The server answers an unknown number with the platform's own
  reply, and a found record is read in the layout the platform's other servers give. Its own
  wordings have not been seen, so the status map holds none: the shared wording rules stage the
  rows they read, and the rest keep no stage.
- The server's pages are GB2312, so its replies are read as GB.
- Rows keep their wall clocks with no instant, as the record names no zone.
- The tracker serves no HTTPS, so its links use plain HTTP and the weekly canary lists the carrier
  instead of probing it.

## Limitations

- No number shape is known, so any waybill of eight to thirty letters and digits with a digit is
  asked, and no delivery carrier is named.
- No delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The server's `EmmisTrack` page with the number in `cno` opens one waybill, on `www.shqyexp.com` or on `www.qepexp.com`.

## Testing

Set `QIANGYAN_TRACKING_NUMBER` (and `QIANGYAN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/qiangyan`.
