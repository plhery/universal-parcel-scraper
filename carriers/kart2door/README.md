# Kart2Door

Kart2Door is SmartKargo's e-commerce delivery network in the United States, moving parcels on airline cargo. Its site
is kart2door.com.

## How it works

1. `direct`: one `GET https://www.kart2door.com/EcomTracking?axb={air waybill}`, the tracking page on Kart2Door's own
   host, with no cookie or token. The first try gets half of the budget.
2. `retry`: one more request when the first fails to reach the page or hangs.

## Notes

- The page is SmartKargo's EcomTracking portal, read by [DeliverDirect's reader](../deliverdirect/ecomtracking.ts) with
  DeliverDirect's status map. The [DeliverDirect README](../deliverdirect/README.md) covers identity, not found and clocks.
- The host reads the same SmartKargo backend as DeliverDirect's and deliver-e's and answers every firm's air waybills,
  so the prefix, not the host, says whose parcel it is. `XDL` waybills are DeliverDirect's: Kart2Door's own tracking
  form sends them to Delta's tracker, and the adapter refuses them before any request with the reason `other_carrier`.
  Other prefixes are asked.
- Kart2Door's page has the graphic list but no table, so events carry no station or place, and only the newest names
  its code. The others are staged by their wording.
- Its not-found notice reads "No tracking records available" and asks to review the air waybill or order number. The
  page does not repeat the number, so not found rests on the request.

## Limitations

- No public Kart2Door waybill is known, and no Kart2Door prefix: the found fixture is the page this host gives for
  DeliverDirect's public sample, read for its layout.
- No detection rule, as no Kart2Door number layout is published. Links open by `axb` or `awbNumber` on `/EcomTracking`;
  `/tracking` is not a page on this host.

## Testing

Set `KART2DOOR_TRACKING_NUMBER` (and optionally `KART2DOOR_UNKNOWN_NUMBER`) outside the repository and run
`npm run test:carriers:live -- carriers/kart2door`. Without them only the not-found answer for an invented waybill runs.
