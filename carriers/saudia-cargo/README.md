# Saudia Cargo

Saudia Cargo is Saudi Arabia's national air cargo carrier, part of the Saudia group and based in Jeddah. SAL Saudi
Logistics Services handles its freight at the Saudi airports and tracks its air waybills.

## Numbers

Its air waybills are the prefix 065, which
[IATA's list](https://www.iata.org/globalassets/iata/services/financial-services/sis/member-list/b16-ispa-attachment-f.pdf)
gives Saudia, and eight digits, the last the first seven's remainder by seven. Enter the whole waybill or its serial.
Another carrier's eleven digits can begin with 065 too, so detection only suggests the airline, and recognition asks
the lookup.

## How it works

1. `direct`: `GET https://sal.sa/TrackShipment/TrackingApi?trackId=<waybill>&CurrentCulture=en-us`, the request behind
   [SAL's tracking page](https://sal.sa/trackshipment). It needs no session, key or CAPTCHA.
2. `retry`: the same request once more when the first did not reach the service.

Saudia's own Track Shipment tab asks for a Google reCAPTCHA, so the adapter does not use it.

An unknown waybill comes back with no origin and no parts, the only not-found. "Invalid AWB Number" is inconclusive.

## Notes

- The reply's `message` is a JSON text. Its `Parts` are the waybill's separate deliveries, each with its events: a
  Cargo-IMP code, SAL's sentence, the flight, the pieces and the airport's clock. [statuses.json](statuses.json) files
  the codes.
- Events of all parts are ordered by their instant at their airport. Lines of one code and minute are the containers
  or flight parts of one scan.
- A plan on a flight (`MAN`) or an offload (`DIS`) keeps the stage before it.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md).

## Limitations

- SAL scans at the Saudi airports. Abroad it shows the flight's departure or arrival only, so a waybill to another
  country ends with its arrival there. Its history is marked partial, so enabled universal providers can complete it.
- Public samples leave Saudi Arabia, so deliveries rest on the Cargo-IMP codes and synthetic replies.
- Origin, destination, pieces and container numbers are not kept.

## Testing

Run `npm run test:carriers:live -- carriers/saudia-cargo`. It asks the public sample and an invented waybill. Set
`SAUDIA_CARGO_TRACKING_NUMBER` outside the repository for another.
