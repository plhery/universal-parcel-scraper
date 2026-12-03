# AirZeta

AirZeta is the South Korean all-cargo airline formed when Air Incheon took over Asiana Airlines' freighters. The
adapter tracks its air waybills through the waybill trace on its cargo portal, portal.airzetacargo.com.

## How it works

1. `direct`: `POST /tracking/searchTraceAirWaybillResult.do` with the form's `prefix` and `awbNumber`, with no
   session, cookie or token. A read that fails to reach the portal, or hangs, is sent once more.

## Notes

- The portal is Asiana's, on AirZeta's host and records. The request, the reply and how it is read are described in
  [Asiana Cargo's README](../asiana-cargo/README.md); the code is shared in
  [tracePortal.ts](../asiana-cargo/tracePortal.ts).
- AirZeta's page shows manifest rows, which Asiana's leaves out; they keep the stage before them.

## Limitations

- The reply's found layout comes from the page's script; no public waybill with a history is known, so the found
  fixture is synthetic.
- The trace takes the number only from its form, so no address opens one shipment.

## Numbers

An AirZeta air waybill is the prefix 994 and an eight-digit serial whose last digit is the first seven modulo 7.
Detection has no rule, since every airline's waybills share the format.

## Testing

`npm run test:carriers:live -- carriers/airzeta`

`AIRZETA_TRACKING_NUMBER` tracks a waybill with a history, and `AIRZETA_UNKNOWN_NUMBER` checks the not-found answer.
