# Icelandair Cargo

Icelandair Cargo is the cargo airline of the Icelandair group in Hafnarfjörður. It flies freight on its own freighters
and in Icelandair's passenger holds between Europe and North America through Keflavík.

## Numbers

Its air waybills are the prefix 108 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 108 too, so detection only suggests the airline,
and recognition asks its tracker.

## How it works

CHAMP's Track & Trace (`https://track.champ.aero/FI`) serves the airline without a CAPTCHA, as it does Biman, so the
adapter is Biman's [Track & Trace reader](../biman-bangladesh/champTrack.ts) with this airline's code and prefix.
[Biman's README](../biman-bangladesh/README.md) describes the requests, how each answer is read and the stages.

1. `direct`: opens the airline's page for its session, then asks its lookup for the waybill.
2. `retry`: the same once more when the first did not reach the tracker.

## Limitations

- No public Icelandair waybill has been found, so its histories rest on the replies the same tracker gives for Biman
  and Vietnam Airlines.
- Origin is not kept, and the nature of the goods is not read.

## Testing

Run `npm run test:carriers:live -- carriers/icelandair-cargo`. It asks an invented waybill.
Set `ICELANDAIR_CARGO_TRACKING_NUMBER` outside the repository for another waybill.
