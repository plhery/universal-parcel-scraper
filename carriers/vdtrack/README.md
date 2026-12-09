# VDtrack

Tracks parcels under VDtrack's own numbers, VD and twelve digits, which marketplace sellers give
buyers instead of the delivering carrier's. VDtrack shows the delivering network's US scans under
them, in Amazon's wording, without naming that network.

## How it works

1. `direct`: one GET of `https://www.vdtrack.com/tracker/<number>`, a server-rendered page with the
   number, the shipment's state and its scans, oldest first. A number VDtrack does not know comes
   back as the same page in the state Not Found, without scans.
2. `retry`: the same read once more after a request fails to reach the site or hangs.

## Notes

- ViaDireta prints VD and twelve digits too. Detection lists VDtrack first, since every such
  number the app tracked and every archived VDtrack page was VDtrack's, and keeps ViaDireta as a
  candidate. Recognition asks VDtrack first, and ViaDireta after it only for a lookup from Portugal
  or from no known country.
- The page gives each scan's wall clock in the scan place's time, without a zone. The shipper's
  hand-over always reads 12:00 am and keeps its day alone. A label's scan, `Shipping label created
  at` its time, is dated month first and to the second, as `10/29/2026 9:41:07 AM`; the status map
  reads its wording without the time.
- The stage is the newest staged scan's. The page's state can lag the scans, In Transit over a scan
  out for delivery, so it leads only when it says delivered or a problem the newest scan does not.
- The delivery scan's place is the recipient's address. Parts with a digit, streets and postcodes,
  are dropped from places, and a part given twice is kept once.
- The relative arrival line, such as "Arriving tomorrow", is not read.

## Limitations

The page names no delivering carrier, carrier number, service or event code, so there is no
hand-off.

## Testing

`npm run test:carriers:live -- carriers/vdtrack`, with `VDTRACK_TRACKING_NUMBER` set outside the
repository for the found case.
