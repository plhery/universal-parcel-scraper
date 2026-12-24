# Dezhengtong Supply Chain

Dezhengtong Supply Chain (德正通, 深圳市德正通供应链管理有限公司) is a Shenzhen forwarder of express, air and sea lines
from China to the Middle East (the United Arab Emirates, Saudi Arabia, Iraq, Iran, Qatar). Its site is
dztlogistics.com.

## How it works

Its tracker at `dztlogistics.kingtrans.net` is a tenant of the Kingtrans (金创) K5 forwarder platform, over HTTPS,
read by the shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- The tracking box on the site opens its own `tracking.html`, whose script asks a relay of the same K5 tenant
  (`GetDZTK5Track` on a bare IP, with a fixed token). The adapter asks the tenant itself.
- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The weekly canary probes the tracker page.

## Limitations

- No Dezhengtong parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `DEZHENGTONG_TRACKING_NUMBER` (and `DEZHENGTONG_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/dezhengtong`.
