# Binuo Supply Chain

Binuo Supply Chain (广州市比诺供应链有限公司) is a Guangzhou forwarder in Baiyun selling small-parcel lines, FBA freight, international express, air and sea freight, China–Hong Kong trucking and warehousing. TrackingMore lists it as BNGYL, with its site, www.binuologistics.com. Its site's tracking box and client sign-in go to this tracker.

## How it works

Its tracker at `szjd.kingtrans.net` is a tenant of the Kingtrans (金创) forwarder platform, over plain HTTP, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know. The tenant
answers slowly, so the read gets twice the platform's usual budget.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The site, whose help page the catalog links, answers over plain HTTP only, so the weekly canary lists
  the carrier instead of probing it.
- Kingtrans's HTTPS certificate for the tracker has expired, so the adapter and the links read it over
  plain HTTP, which answers the same pages. Pasted HTTPS links still read.

## Limitations

- No Binuo parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Set `BINUO_SUPPLY_CHAIN_TRACKING_NUMBER` (and `BINUO_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/binuo-supply-chain`.
