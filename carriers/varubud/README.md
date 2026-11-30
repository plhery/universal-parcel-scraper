# Varubud

Varubud is a carrier in Eskilstuna, with a terminal in Västerås, for courier work, scheduled
routes, cold transport, dangerous goods and storage in Mälardalen.

## How it works

Its tracker at `varubudse.opter.cloud` is a tenant of the Opter Track & Trace page, read by the
shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Varubud's page declares year-first dates, the layout Opter documents, and times in any other
  layout are a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Varubud number, so there is no rule and detection never offers the carrier.
The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `varubudse.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Varubud's subdomain is read.

## Testing

`VARUBUD_TRACKING_NUMBER=… VARUBUD_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/varubud`
