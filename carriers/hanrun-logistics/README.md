# Hanrun Logistics

Hanrun Logistics (韩润物流) is a Chinese forwarder. kuaidi100 lists it under the code hgzx with this tracker as its page.

## How it works

Its tracker at `hgzx.kingtrans.cn` is a tenant of the Kingtrans (金创) forwarder platform, over HTTPS, read by the
shared client in [kingtrans.ts](../yinghui/kingtrans.ts) with this carrier's host:

1. `direct`: the page's two requests. `POST /WebTrack?action=list` with the number keeps it in the
   session the page opens; `POST /WebTrack?action=repeat` in that session answers an XML record. No
   account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

A track without the partner's number is the tracker's answer for a waybill it does not know.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone. Rows are staged by the
  shared wording rules; a row they do not read has no stage.
- The weekly canary probes the tracker page.

## Limitations

- No Hanrun Logistics parcel has been seen found, and its own wordings have not been seen: the found record
  is read in the layout the platform's other tenants give. The live check covers the two requests
  and the not-found answer.
- The result names the delivering carrier only when the partner's number has one carrier's own layout.

## Numbers

kuaidi100's page for the carrier gives a number as the example to type, which Hanrun's tracker answers.
One number does not show a layout, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tracking page reads the numbers from its `bills` parameter and looks them up on load.

## Testing

Run `npm run test:carriers:live -- carriers/hanrun-logistics`. The history check reads the public sample unless
`HANRUN_LOGISTICS_TRACKING_NUMBER` names another number; the not-found check runs when `HANRUN_LOGISTICS_UNKNOWN_NUMBER` is set.
