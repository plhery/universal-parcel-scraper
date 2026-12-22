# Vietnam Airlines Cargo

Vietnam Airlines is Vietnam's national airline, based in Hanoi. Its cargo service carries freight on its flights.

## Numbers

Its air waybills are the prefix 738 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 738 too, so detection only suggests the airline,
and recognition asks its tracker.

## How it works

CHAMP's Track & Trace (`https://track.champ.aero/VN`) serves the airline without a CAPTCHA, as it does Biman, so the
adapter is Biman's [Track & Trace reader](../biman-bangladesh/champTrack.ts) with this airline's code and prefix.
[Biman's README](../biman-bangladesh/README.md) describes the requests, how each answer is read and the stages.

1. `direct`: opens the airline's page for its session, then asks its lookup for the waybill.
2. `retry`: the same once more when the first did not reach the tracker.

## Limitations

- The tracker keeps old waybills, and airlines reuse serials: a number can answer with a shipment of years ago.
- Origin is not kept, and the nature of the goods is not read.

## Testing

Run `npm run test:carriers:live -- carriers/vietnam-airlines-cargo`. It asks the public sample and an invented waybill.
Set `VIETNAM_AIRLINES_CARGO_TRACKING_NUMBER` outside the repository for another waybill.
