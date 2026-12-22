# Zhongmao International Supply Chain

Zhongmao International Supply Chain (中贸国际供应链, 中贸国际供应链管理（深圳）有限公司) is a Shenzhen forwarder for Amazon
FBA shipments. Its site www.zm-ex.com links its tracker.

## How it works

Its tracker is its page on NextSLS's shared trace tracker (`tracking.nextsls.com/trace?app=5fd88fa03aff97030609bfea`), over
HTTPS, read by the shared client in [nextsls.ts](../hosto/nextsls.ts) with this carrier's `app` id:

1. `direct`: the page's lookup, `GET /rest/trace/tracking/lists?app=5fd88fa03aff97030609bfea&number=<number>`, which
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
- The weekly canary probes the shared trace page, as its site is served over plain HTTP.

## Limitations

- No Zhongmao International Supply Chain parcel has been seen found, and its own wordings have not been seen: the found reply is
  read in the layout another forwarder's page on the shared tracker gives in a public archived reply.
  The live check covers the lookup and the generic failure.

## Numbers

No public page shows a Zhongmao International Supply Chain number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `ZHONGMAO_SUPPLY_CHAIN_TRACKING_NUMBER` (and `ZHONGMAO_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/zhongmao-supply-chain`.
