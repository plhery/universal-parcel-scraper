# Meyership

Meyership is a transport and logistics company in Mo i Rana serving Helgeland, with road, air, sea,
container and rail freight and warehousing. Its group includes Meyership Logistikk and Mosjøen
Transport.

## How it works

Its tracker is its own Opter Track & Trace server at `kundeportal.meyership.no/ms/opter`, read by
the shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /ms/opter/tt/api/internal/<number>`, the page's own request, which answers JSON
   without a session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Meyership's page declares day-first dates. Times in that layout and Opter's documented year-first
  one are read, and any other layout is a schema failure. Rows keep their wall clocks with no
  instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Meyership number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/ms/opter/TT?keyword=<number>` on `kundeportal.meyership.no` opens one parcel.

## Testing

`MEYERSHIP_TRACKING_NUMBER=… MEYERSHIP_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/meyership`
