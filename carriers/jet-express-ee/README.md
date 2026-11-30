# Jet Express

Jet Express, Jet Express OÜ of Tallinn, is an Estonian courier and transport company: same-day
courier in Tallinn, deliveries across Estonia, and international road, air and sea freight.

## How it works

Its tracker at `portal.kuller.ee/opter` is a white-label Opter Track & Trace page, read by the
shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /opter/tt/api/internal/<number>`, the page's own request, which answers JSON
   without a session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Jet Express's page declares year-first dates, the layout Opter documents, and times in any other
  layout are a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

Its tracker finds a shipment by its order number. No layout is published and its tracker has found
no public number, so there is no rule and detection never offers the carrier. The tests use
made-up numbers.

## Links

`/opter/TT?keyword=<number>` on `portal.kuller.ee` opens one parcel.

## Testing

`JET_EXPRESS_EE_TRACKING_NUMBER=… JET_EXPRESS_EE_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/jet-express-ee`
