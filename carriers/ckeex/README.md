# CkeEx

CkeEx (希凯易), run by Zhejiang CKEEX International Freight Forwarding, founded in Shaoxing in
1998, sends express parcels and air freight from China through its branches in East China and
stations abroad, and resells FedEx and other carriers' services. Its site is ckeex.com.

## How it works

Its tracking page at `www.ckeex.com` asks the site's own GInfo (Emmis) server, read by the shared
client in [ginfo.ts](../hgd/ginfo.ts) with this carrier's host:

1. `direct`: one GET to `cgi-bin/GInfo.dll?MfcISAPICommand=EmsApiTrack&cno=<number>`, with the
   tracking page as the referring page. A found waybill comes back as its summary and rows; `-102`
   is the answer for a number the server holds nothing under, the only not-found.
2. `retry`: the same request once more after it fails to reach the server or hangs.

No account, key, cookie, CAPTCHA or browser is needed. Recognition asks the same lookup.

## Notes

- No CkeEx parcel has been seen. The server answers an unknown number with the platform's own
  reply, and a found record is read in the layout the platform's other servers give. Its own
  wordings have not been seen, so the status map holds none: the shared wording rules stage the
  rows they read, and the rest keep no stage.
- The server's pages are GB2312, so its replies are read as GB.
- The tracking page moves rows written at `DUBAI UAE` back four hours to show Dubai's clock, so
  those rows are dated on China's clock, the forwarder's own, with that basis stated. Other rows
  keep their wall clocks with no instant.

## Limitations

- No number shape is known, so any waybill of seven to thirty letters and digits with a digit is
  asked.
- The page shows the FedEx number of shipments sent on its FedEx services. No record has shown
  where the server puts it, so no delivery carrier is named.
- No delivery estimate. The signature is not kept.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

Tracking links carry the number as `nos` on the tracking page.

## Testing

Set `CKEEX_TRACKING_NUMBER` outside the repository for a found waybill and run
`npm run test:carriers:live -- carriers/ckeex`. The not-found check asks an invented number, or
`CKEEX_UNKNOWN_NUMBER` when set.
