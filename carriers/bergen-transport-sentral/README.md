# Bergen Transport Sentral

Bergen Transport Sentral is a Bergen transport company for courier work and road, sea, air and rail
freight, with third-party logistics.

## How it works

The site's Pakkesporing link opens Bergen Transport Sentral's Opter Track & Trace page at
`bergentsno.opter.cloud`, read by the shared Opter reader described in
[Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Bergen Transport Sentral's page declares day-first dates. Times are read in that layout and
  Opter's documented year-first one, and any other layout is a schema failure. Rows keep their wall
  clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Bergen Transport Sentral number, so there is no rule and detection never
offers the carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `bergentsno.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Bergen Transport Sentral's subdomain is read.

## Testing

`BERGEN_TRANSPORT_SENTRAL_TRACKING_NUMBER=… BERGEN_TRANSPORT_SENTRAL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/bergen-transport-sentral`
