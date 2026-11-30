# Enset

Enset is a Finnish carrier with terminals in Pirkkala near Tampere, Turku, Vantaa and Pori. It runs
scheduled distribution, early, overnight and same-day deliveries, crane, temperature-controlled and
ADR transport, and trunk routes between its terminals.

## How it works

Enset's tracker is an Opter Track & Trace page at `ensetfi.opter.cloud`, read by the shared Opter reader
described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Enset's page is in Finnish and declares day-first dates without leading zeros, as `3.4.2026`.
  Times are read in that layout, with or without the zeros, and in Opter's documented year-first
  one; any other layout is a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows an Enset number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `ensetfi.opter.cloud` opens one parcel. Opter hosts many carriers, so only Enset's
subdomain is read.

## Testing

`ENSET_TRACKING_NUMBER=… ENSET_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/enset`
