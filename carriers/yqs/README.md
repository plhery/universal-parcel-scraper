# YQS Logistics

YQS Logistics (悦其胜, 深圳市悦其胜物流有限公司), trading as 天凡国际物流, is a Shenzhen air line from
China to Mexico, duties paid, with Mexican last-mile delivery. Its site yqslogistics.com serves
plain HTTP only; its tracker is its tenant page on the NextSLS forwarder platform.

## How it works

Its tracker is its page on NextSLS's shared trace tracker (`tracking.nextsls.com/trace?app=686f63bc81cc2241b447ab39`), over
HTTPS, read by the shared client in [nextsls.ts](../hosto/nextsls.ts) with this carrier's `app` id:

1. `direct`: the page's lookup, `GET /rest/trace/tracking/lists?app=686f63bc81cc2241b447ab39&number=<number>`, which
   answers JSON for a shipment id, the client's reference or the delivery carrier's number. No account,
   key, CAPTCHA or browser is needed.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The tracker answers a number this `app` id does not know with the same generic failure
("抱歉！操作失败，请重新操作。") as a lookup that fails, so that answer is inconclusive, never a missing
parcel. Another forwarder's shipment on the same host gets that failure too.

## Notes

- Rows keep their wall clocks with no instant, as the platform gives no zone; a row the forwarder
  dates at 00:00:00 keeps its day alone. The platform's own rows (the order booked, a hub taking the
  goods in or sending them on, the shipment leaving) are staged by their wording; the rows the
  forwarder's staff type are staged by the shared wording rules, and a row they do not read has no
  stage.
- The reply names the delivery carrier by its code, with that carrier's number. They hand the parcel over
  when the number is one of the carrier's; one that fits several networks of a brand goes alone.
- The weekly canary probes the shared trace page.

## Limitations

- No YQS Logistics parcel has been seen found, and its own wordings have not been seen: the found reply is
  read in the layout another forwarder's page on the shared tracker gives in a public archived reply.
  The live check covers the lookup and the generic failure.

## Numbers

No public page shows a YQS number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The tenant page reads numbers from its `numbers` parameter beside its `app` id. Other forwarders
share the NextSLS host, so only links with YQS's `app` id are read.

## Testing

Set `YQS_TRACKING_NUMBER` (and `YQS_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/yqs`.
