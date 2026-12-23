# MBE Spain

Mail Boxes Etc. centres in Spain ship parcels with couriers such as UPS and give each shipment
an MBE code: ES, the centre's four digits, then two and ten letters or digits, written with two
hyphens. MBE Spain's tracker shows the courier's name, who signed and the courier's scans.
Tracked through the MBE network's hub, then that page.

## How it works

1. `hub`: one `GET https://api.mbehub.it/tracking?trackingNumber={code}&countryId=ES`, the
   MBE network's tracking service that MBE Croatia's tracker calls, read with
   [MBE Italy's reader](../mbe-it/hub.ts). It answers an HTTP client without Akamai, with the
   courier's scans to the second and the courier's own number. Whatever it fails with, its
   "Tracking number not found" included, the page below has the last word.
2. `direct`: one `GET https://www.mbe.es/es/tracking?c={code}`, the page the tracker's search
   form opens.
3. `retry`: one more request when the first fails to reach the site or hangs.
4. `trawl`: Akamai refuses the site to clients it takes for robots and answers them with HTTP 403
   "Access Denied". After that refusal, the configured browser service opens the same address and
   the adapter reads the page it renders. Rate limits, definite answers and changed pages do not
   launch a browser.

- A code the tracker does not hold gets its "no result" notice, read as not found. A page that
  answers another code is inconclusive.

## Notes

- The tracker finds a code only with its hyphens, so the adapter writes them back into a code
  given without them.
- The hub names the courier's own number, so a UPS number its rules claim becomes the delivery
  carrier's. The page names the courier, `(UPS)` beside the MBE code, but not its number, so a
  page read sets no delivery carrier.
- The wordings the page shows are staged by MBE Spain's map, the others by the hub's.
- Each scan is the courier's place, a hyphen, then its wording in Spanish. The place goes to the
  location and the wording is staged.
- The page gives clocks without a zone, so each scan keeps its wall clock as `local_time`. The hub gives SEUR's scans
  in UTC, so those have a `time`.
- The delivery clock in the page's header is not kept; the delivered scan has the same clock.
- The code's last ten characters are a counter padded with zeros, in Spain and in Italy alike. The rule asks for
  four of those zeros, so another reference that opens on ES is not taken for a code.

## Limitations

- No delivery estimate, weight or recipient, and no courier number from a page read.
- Only the courier's wordings seen so far are staged; others keep their text without a stage.
- The page needs TRAWL in practice, since Akamai refuses HTTP clients and headless browsers, so a
  code the hub does not hold is settled only with TRAWL configured.

## Testing

`npm run test:carriers:live -- carriers/mbe-es`. It reads the public sample unless
`MBE_ES_TRACKING_NUMBER` is set; `FLARESOLVERR_URL` and `MBE_ES_UNKNOWN_NUMBER` add the not-found
check through the page.
