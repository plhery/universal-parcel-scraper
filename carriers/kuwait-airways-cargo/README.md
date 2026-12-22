# Kuwait Airways Cargo

Kuwait Airways Cargo is the air cargo service of Kuwait Airways, Kuwait's national airline. Its air waybills are
tracked on its site.

## Numbers

Its air waybills are the prefix 229 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 229 too, so detection only suggests the airline,
and recognition asks its lookup.

## How it works

1. `direct`: `GET https://services.kuwaitairways.com/cargo/api/GetCargoInfo/229/<serial>/en`, the request behind the
   [tracking page](https://www.kuwaitairways.com/en/cargo/tracking). It needs no session, key or CAPTCHA.
2. `retry`: the same request once more when the first did not reach the service.

The service leaves out its certificate's intermediate, so the adapter brings it.

`responseCode` `1` answers a waybill it knows. `-1` comes with "Could not find AWB" and the waybill for one it does not
hold; `-1` with other words is inconclusive.

## Notes

- `segments` lists the milestones, each with a Cargo-IMP code, wording, station, flight and clock. `sequenceNo` orders
  them. [statuses.json](statuses.json) files the codes.
- A milestone of goods split over several parts of a flight comes once for each part. They are one scan.
- `routingBox` holds two milestones a station: received and departed at the first, received from the flight and
  delivered at the last. One that `segments` leaves out is read from there.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, as on
  [Biman's tracker](../biman-bangladesh/README.md).
- Clocks are the station's, which is a bare airport code.

## Limitations

- The public sample stops at its departure, so arrivals and deliveries rest on the Cargo-IMP codes and synthetic
  replies.
- Origin, destination, pieces and the flight schedule are not kept.

## Testing

Run `npm run test:carriers:live -- carriers/kuwait-airways-cargo`. It asks the public sample and an invented waybill.
Set `KUWAIT_AIRWAYS_CARGO_TRACKING_NUMBER` outside the repository for another.
