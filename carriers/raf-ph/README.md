# RAF International Forwarding

RAF International Forwarding, on NAIA Avenue in Manila, is a freight forwarder and customs broker
with an express and e-commerce service, RAF Express. Its guest tracker is a GETOnline page that
Frontier Force hosts for it under the member id `stid=raf`. Tracked through that page.

## How it works

1. `direct`: one `GET https://tracking.frontierforce.com/go/plm-tracking?stid=raf&cn={number}`.
   It needs no cookie, token, key or browser. The server writes the history into the page's
   script: for each scan the number, the event's wording and number, its location and its clock.
2. `retry`: one more attempt after a network failure.

- The page and its parser are the ones SkyNet Worldwide Express, SkyQuick and RR Express use,
  shared in [`getonline.ts`](../skynet-worldwide/getonline.ts).
- An unknown number gets the page's "No tracking found" notice. A 404 or a redirect is a moved
  route, an empty page is inconclusive and a firewall page is a challenge.
- Every scan must name the number asked.
- Recognition makes the same request.

## Notes

- `stid` picks RAF's records: another member's number gets the notice for an unknown one.
- No public number shows a history under RAF's id. The event numbers are the GETOnline network's,
  the same for SkyNet, DPEX, SkyQuick and RR Express wherever they meet, so the scans are staged
  by SkyNet's map; an event number it does not know falls to the wording rules.
- The tracker answers more than whole numbers, so the adapter sends only eight to twenty letters
  and digits.
- Each scan's clock is the station's wall clock to the minute, with no zone. A scan in a country
  with one clock is dated on it; a scan in a country with several zones stays `local_time`.
- The service (`service_name`), the destination's town (`receiver_address`) and a delivery's masked
  signatory (`signed_by`) are read. The sender's reference is not kept.

## Limitations

- No ETA, weight or delivery time as an instant.
- The parser has not seen a RAF history.

## Numbers

No public page shows one of its numbers, so there is no rule.

## Links

`tracking.frontierforce.com/go/plm-tracking?cn=<number>&stid=raf` opens one shipment under RAF's
brand. On that host the library reads `cn` only when `stid` is `raf`.

## Testing

`npm run test:carriers:live -- carriers/raf-ph`, with `RAF_PH_TRACKING_NUMBER` and optionally
`RAF_PH_UNKNOWN_NUMBER` set outside the repository.
