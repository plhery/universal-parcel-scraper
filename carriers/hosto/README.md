# HOSTO Logistics

HOSTO Logistics (豪速通) is a Shenzhen forwarder selling FBA freight, commercial express and air
freight. Its site, hostoexp.com, does not answer HTTPS, so the catalog opens its tracker instead.

## How it works

Its tracker at `hasuto.nextsls.com` is a tenant of the NextSLS forwarder platform, over HTTPS, read by the
shared client in [nextsls.ts](nextsls.ts) with this carrier's host:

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
- The tracker matches a client's reference whole, so the number reaches every NextSLS tenant with its
  hyphens ([number.ts](number.ts)): without them the same characters name no shipment.
- The postcode is the address, and a row that names the courier, their phone, who signed or the pickup point
  fills those fields; the scans leave those clauses out.
- The reply names the delivery carrier by its code, with that carrier's number. They hand the parcel over
  when the number is one of the carrier's; one that fits several networks of a brand goes alone.
- The weekly canary probes the tracker page.

## Limitations

- No HOSTO Logistics parcel has been seen found, and its own wordings have not been seen: the found reply is
  read in the layout another tenant of the platform gives in a public archived reply. The live check
  covers the lookup and the generic failure.

## Numbers

No public page shows a HOSTO number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Set `HOSTO_TRACKING_NUMBER` (and `HOSTO_UNKNOWN_NUMBER` for the generic failure) outside the
repository and run `npm run test:carriers:live -- carriers/hosto`.
