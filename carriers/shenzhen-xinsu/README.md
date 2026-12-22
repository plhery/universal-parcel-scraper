# Shenzhen Xinsu International Supply Chain

Shenzhen Xinsu International Supply Chain (信速国际, 深圳信速国际供应链有限公司) is a Shenzhen supply chain company. Its
tracker is its tenant of the NextSLS forwarder platform, which names the firm in the page's settings
(`/tracking/app?config=1`). It is not [Xinsu International](../xinsu/README.md), the Guangzhou firm
广州新速国际供应链有限公司, whose name is written with other characters and whose tracker runs on Kingtrans.

## How it works

Its tracker at `xinsux.nextsls.com` is a tenant of the NextSLS forwarder platform, over HTTPS, read by the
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

## Limitations

- No Shenzhen Xinsu International Supply Chain parcel has been seen found, and its own wordings have not been seen: the found reply is
  read in the layout another tenant of the platform gives in a public archived reply. The live check
  covers the lookup and the generic failure.

## Numbers

No public page shows a Shenzhen Xinsu International Supply Chain number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `SHENZHEN_XINSU_TRACKING_NUMBER` (and `SHENZHEN_XINSU_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/shenzhen-xinsu`.
