# Xunyue Logistics

Xunyue Logistics (义乌市迅越物流有限公司) is a Yiwu forwarder selling duty-paid delivery to the United States, the European Union, Germany and the United Kingdom, shipping to Australia and New Zealand, and warehousing in China. 17TRACK lists it as XUNYUE (迅越物流), with its site, www.xylogistics.ltd.

## How it works

Its tracker at `xunyue.hk.nextsls.com` is its own tenant of the NextSLS forwarder platform, over HTTPS, read by the
shared client in [nextsls.ts](../hosto/nextsls.ts) with this carrier's host. The tracker names the firm in its
settings (`/tracking/app?config=1`).

1. `direct`: the page's lookup, `GET /tracking/app?inajax=1&tracking_number=<number>`, which answers
   JSON for a shipment id, the client's reference or the delivery carrier's number. No account, key,
   CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers a number it does not know with the same generic failure ("抱歉！操作失败，请重新操作。")
as a lookup that fails, so that answer is inconclusive, never a missing parcel.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone; a row the forwarder
  dates at 00:00:00 keeps its day alone. The platform's own rows (the order booked, a hub taking the
  goods in or sending them on, the shipment leaving) are staged by their wording; the rows the
  forwarder's staff type are staged by the shared wording rules, and a row they do not read has no
  stage.
- The reply names the delivery carrier by its code, with that carrier's number. They hand the parcel over
  when the number is one of the carrier's; one that fits several networks of a brand goes alone.
- The weekly canary probes its site.

## Limitations

- No Xunyue Logistics parcel has been seen found, and its own wordings have not been seen: the found reply is read
  in the layout another forwarder's page on the platform gives in a public archived reply. The live check covers the
  lookup and the generic failure.

## Numbers

No public page shows one of its tracking numbers or states their layout, so there is no rule: detection never offers
the carrier, and parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `XUNYUE_LOGISTICS_TRACKING_NUMBER` (and `XUNYUE_LOGISTICS_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/xunyue-logistics`.
