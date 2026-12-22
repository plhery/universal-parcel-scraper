# AZAL Cargo

AZAL Cargo is the cargo service of Azerbaijan Airlines (AZAL), Azerbaijan's state airline, based at Heydar Aliyev
International Airport in Baku. It carries freight on its passenger flights and its own freighters.

## Numbers

Its air waybills are the prefix 771 and eight digits, the last the first seven's remainder by seven. Enter the whole
waybill or its serial. Another carrier's eleven digits can begin with 771 too, so detection only suggests the airline,
and recognition asks its tracker.

## How it works

CHAMP's Track & Trace (`https://track.champ.aero/J2`) serves the airline without a CAPTCHA, as it does Biman, so the
adapter is Biman's [Track & Trace reader](../biman-bangladesh/champTrack.ts) with this airline's code and prefix.
[Biman's README](../biman-bangladesh/README.md) describes the requests, how each answer is read and the stages.

1. `direct`: opens the airline's page for its session, then asks its lookup for the waybill.
2. `retry`: the same once more when the first did not reach the tracker.

## Limitations

- No public AZAL waybill has been found, so its histories rest on the replies the same tracker gives for Biman and
  Vietnam Airlines.
- Origin is not kept, and the nature of the goods is not read.

## Testing

Run `npm run test:carriers:live -- carriers/azerbaijan-airlines-cargo`. It asks an invented waybill.
Set `AZERBAIJAN_AIRLINES_CARGO_TRACKING_NUMBER` outside the repository for another waybill.
