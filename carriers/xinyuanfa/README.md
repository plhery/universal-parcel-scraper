# Xinyuanfa International Logistics

Xinyuanfa International Logistics (鑫源发国际物流) is a Pearl River Delta forwarder selling air and sea freight, special lines to Southeast Asia, the Middle East, the United States and Europe, international express, China-Europe rail and overseas warehouse fulfilment. 17TRACK lists it as SZXYF, with its site, www.xyffai.com.

## How it works

Its tracker is its page on NextSLS's shared trace tracker
(`tracking.nextsls.com/trace?app=65112be873f0423ff313ef1f`), over HTTPS, read by the shared client in
[nextsls.ts](../hosto/nextsls.ts) with this carrier's `app` id. The tracking page on its site embeds this page.

1. `direct`: the page's lookup, `GET /rest/trace/tracking/lists?app=65112be873f0423ff313ef1f&number=<number>`, which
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
- The weekly canary probes its site.

## Limitations

- Its known shipment holds the platform's own rows and scans copied from DHL Express. Rows its staff type have not
  been seen.

## Numbers

The example in its tracking page's search field, XYF and five digits, is a real shipment. GLS's parcel codes can read
the same, so there is no rule: detection never offers the carrier, and parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `XINYUANFA_TRACKING_NUMBER` (and `XINYUANFA_UNKNOWN_NUMBER` for the generic failure) outside the repository and
run `npm run test:carriers:live -- carriers/xinyuanfa`.
