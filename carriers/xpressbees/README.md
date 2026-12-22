# Xpressbees

Tracks Indian Xpressbees waybills through the tracking page of xpressbees.com.

## How it works

1. `direct`: `GET https://www.xpressbees.com/api/tracking/<waybill>`, the request behind a
   shipment's history on [the tracking page](https://www.xpressbees.com/shipment/tracking). The page's
   search asks for an ALTCHA answer first; this request asks for none, but fails with HTTP 500 without
   an xpressbees.com `Referer`.
2. `retry`: one more try when the request fails to reach Xpressbees or hangs.
3. `seller`: the anonymous tracking feed of Xpressbees' seller platform, `shipmentv2.xpressbees.com`,
   when the page fails. It has only the waybills booked there, so a waybill it lacks leaves the page's
   failure as the answer. Its host name contains `uat`, as the deployed client names it. A reply must
   name both the waybill and Xpressbees, because the platform also tracks other couriers.

The page names the waybill in its reply. An unknown number, a made-up one included, gets the same reply
without scans, which is not found.

## Notes

- Scan clocks are India's: the seller feed gives the same scans as instants.
- The labels are mapped whole in [status.ts](status.ts); others stay without a stage. A movement or a
  round on the way back to the sender is an exception, the return under way, and "Return Delivered" is
  returned.
- The page's expected day is read while the parcel is on its way to its recipient.
- The seller feed's summary can stay `rto` after the return is over, so the newest scan gives the stage.
- The page's delivery code for the courier needs a code sent to the recipient's phone and is not read.

## Numbers

Waybills are fourteen digits, or fifteen starting `153`. Fourteen digits are DPD's and many other
carriers' shape, so Xpressbees is only suggested, for those starting `1` or `9`, and recognition asks its
page about them for lookups from India alone.

## Links

The link opens the tracking page with the waybill in its field; the reader answers the check and
searches. Links to the seller platform's tracking page are read too.

## Live test

`XPRESSBEES_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/xpressbees`.
