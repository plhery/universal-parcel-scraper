# Xiangtai International Freight

Xiangtai International Freight (翔泰国际, 广州市翔泰国际货运代理有限公司) is a Guangzhou freight forwarder. Its tracker is
its tenant of the NextSLS forwarder platform, which names the firm in the page's settings
(`/tracking/app?config=1`).

## How it works

Its tracker at `gzxtgs.nextsls.com` is a tenant of the NextSLS forwarder platform, over HTTPS, read by the
shared client in [nextsls.ts](../hosto/nextsls.ts) with this carrier's host:

1. `direct`: the page's lookup, `GET /tracking/app?inajax=1&tracking_number=<number>`, which answers
   JSON for a shipment id or the client's reference. No account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The platform answers a number it does not know with the same generic failure ("抱歉！操作失败，请重新操作。")
as a lookup that fails, so that answer is inconclusive, never a missing parcel.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone; a row the forwarder
  dates at 00:00:00 keeps its day alone. The platform's own rows (the order booked, a hub taking the
  goods in or sending them on, the shipment leaving) are staged by their wording. The
  forwarder's staff type the freight steps in Chinese, followed by English that names the container,
  the vessel or a day, so the Chinese step alone finds its stage. A booking waiting for its review or
  its bill, a vessel's new day and a container moved to a later vessel have none. The shared wording
  rules read any other row.
- The reply names the delivery carrier by its code, with that carrier's number. They hand the parcel over
  when the number is one of the carrier's; one that fits several networks of a brand goes alone.
- The weekly canary probes the tracker page.

## Limitations

- The found reply is read in the layout of this tenant's own public archived reply, which the
  parser tests use.

## Numbers

The tracker answers a client's reference (`XTSE2601-552`) and the shipment id it names. The numbers have
no rule, so detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `XIANGTAI_TRACKING_NUMBER` (and `XIANGTAI_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/xiangtai`.
