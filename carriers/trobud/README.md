# Trobud

Trobud is a Tromsø courier founded in 2005 to continue Tromsø Bud-Ekspress, and its vans cover most
of Troms. It also delivers DHL Express parcels in Troms; those keep their DHL numbers and are tracked
at [DHL Express](../dhl-express/README.md).

## How it works

Its tracker at `trobudno.opter.cloud` is a tenant of the Opter Track & Trace page, read by the
shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Trobud's page declares day-first dates. Times in that layout and Opter's documented year-first
  one are read, and any other layout is a schema failure. Rows keep their wall clocks with no
  instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Trobud number, so there is no rule and detection never offers the carrier.
The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `trobudno.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Trobud's subdomain is read.

## Testing

`TROBUD_TRACKING_NUMBER=… TROBUD_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/trobud`
