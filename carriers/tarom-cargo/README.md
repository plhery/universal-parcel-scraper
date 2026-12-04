# TAROM Cargo

TAROM, Romania's national airline, carries freight in the holds of its passenger flights. Its Track&Trace page
sends air waybills to CHAMP's freight.aero tracker, which the adapter reads through the browser tracking service.

## How it works

1. `trawl`: Biman's [freight.aero reader](../biman-bangladesh/freightAero.ts) opens
   `https://www.freight.aero/tracking.asp#<waybill>` in the browser service with TAROM's code and prefix. The
   service picks `RO - Tarom` in the page's airline list, enters the serial, passes the page's reCAPTCHA v2
   checkbox and keeps the one lookup the page then posts for the whole waybill.

The tracker's reply must name the waybill asked and TAROM's code, RO. Events, stages, places and the station
clocks are read as [Biman's README](../biman-bangladesh/README.md) describes, with Biman's status map.

## Limitations

No public TAROM air waybill has been found, so the reader's handling rests on Biman's replies from the same
tracker. A refused reCAPTCHA token and an outage both answer with a bare server error page, so both are
inconclusive.

## Numbers

A TAROM air waybill is its prefix 281 and an eight-digit serial whose last digit is the first seven modulo 7;
the serial alone is accepted too. Detection has no rule, since every airline's waybills share the format.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/tarom-cargo/adapter.live.test.ts
```

`TAROM_CARGO_TRACKING_NUMBER` tracks a waybill through the browser service at `FLARESOLVERR_URL`, and
`TAROM_CARGO_UNKNOWN_NUMBER` checks the not-found answer.
