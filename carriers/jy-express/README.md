# JY Express

JY Express (捷优国际, 广东捷优国际供应链有限公司) is a Guangzhou forwarder shipping goods from China to Amazon
warehouses and buyers abroad, by express, dedicated lines and small-parcel services; its logo reads
JY-EXPRESS and 17TRACK lists it as JY-EXP. It has no bare "JY" alias: 17TRACK gives that name to 佳赢物流, a
China to Russia line.

## How it works

Its tracker at `jieyou.nextsls.com` is a tenant of the NextSLS forwarder platform, over HTTPS, read by the
shared client in [nextsls.ts](../hosto/nextsls.ts) with this carrier's host:

1. `direct`: the page's lookup, `GET /tracking/app?inajax=1&tracking_number=<number>`, which answers
   JSON for a shipment id or the client's reference. No account, key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The platform answers a number it does not know with the same generic failure ("抱歉！操作失败，请重新操作。")
as a lookup that fails, so that answer is inconclusive, never a missing parcel.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone; a row the forwarder
  dates at 00:00:00 keeps its day alone. The platform's own rows (the order booked, a hub taking the
  goods in or sending them on, the shipment leaving) are staged by their wording; the rows the
  forwarder's staff type are staged by the shared wording rules, and a row they do not read has no
  stage.
- The reply names the delivery carrier by its code, with that carrier's number. They hand the parcel over
  when the number is one of the carrier's; one that fits several networks of a brand goes alone.
- The weekly canary probes the tracker page.
- The tracking page on jy-express.cn says its tracking interface is not set up.

## Limitations

- No JY Express parcel has been seen found, and its own wordings have not been seen: the found reply is
  read in the layout another tenant of the platform gives in a public archived reply. The live check
  covers the lookup and the generic failure.

## Numbers

Its trackers accept three to forty letters, digits, hyphens and underscores, and no public page shows a JY
Express number, so there is no rule. Many of its shipments travel under a partner's number.

## Testing

Set `JY_EXPRESS_TRACKING_NUMBER` (and `JY_EXPRESS_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/jy-express`.
