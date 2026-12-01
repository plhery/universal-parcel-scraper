# PanStar International Express

PanStar International Express (PIEX, 팬스타국제특송) is the express parcel service of the PanStar
shipping group: shops' parcels from Japan and China cross to Busan on PanStar's cargo ferries,
clear customs there and go to a Korean carrier for delivery. The tracking forms on panstar.co.kr
and piex.co.kr open the house bill on expressWeb, the tracker a number of Korean forwarders share.

## How it works

The shared expressWeb tracker in [GSM NtoN's expressweb.ts](../gsm-nton/expressweb.ts), described in
[GSM NtoN's README](../gsm-nton/README.md), reads it under PanStar's forwarder code, `PANE`:

1. `direct`: the bill's bound, then its header and its rows, as the tracing page asks them.
   `{"data":"null"}` for the bound is not found.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

## Notes

- expressWeb keeps each forwarder's bills apart: a bill under another forwarder's code is not
  found under `PANE`, and an unknown code fails with a server error.
- Rows keep their wall clocks and are staged by the platform's status codes.

## Limitations

- No PanStar bill is public. The found layout is read from GSM NtoN's sample on the same platform,
  and the live check covers the request and the empty answer.
- The sites' forms name CJ Logistics as the delivering carrier; the header's delivery code for it
  is not known, so the result may not name the Korean carrier.

## Numbers

No public page shows a PanStar bill, so there is no rule. Detection never offers the carrier:
parcels reach it by an explicit carrier or a link to its tracing page.

## Links

The catalog links each bill to expressWeb's tracing page under `PANE`, and reads such links only
with that code.

## Testing

`npm run test:carriers:live -- carriers/panstar-express` checks the empty answer for a made-up
bill; set `PANSTAR_EXPRESS_TRACKING_NUMBER` outside the repository for a found one.
