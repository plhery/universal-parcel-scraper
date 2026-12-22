# Biman Bangladesh Airlines

Biman is Bangladesh's national airline. Its air waybills are read on CHAMP's trackers: Track & Trace over plain HTTP,
and freight.aero, which Biman's cargo site links, through the browser tracking service.

## How it works

1. `direct`: opens `https://track.champ.aero/bg` for its session cookies, then asks
   `https://track.champ.aero/track_and_trace_bridge.asp` for the waybill. Without the page's session the lookup is
   refused.
2. `retry`: the same once more when the first did not reach the tracker.
3. `trawl`: only when the page asks for a CAPTCHA. The browser service opens
   `https://www.freight.aero/tracking.asp#<waybill>` in a fresh context, picks Biman in the page's airline list, enters
   the serial and asks. The page shows a reCAPTCHA v2 checkbox; the service's audio solver answers it, or during the
   solver's pause the checkbox is clicked alone. Once it calls back, the page posts the lookup to
   `https://www.freight.aero/tracking_service.asp`. Only that lookup for the whole waybill reaches the tracker, once,
   and the service hands back the waybill's route, status and events.

Both trackers list the same events in the same order, in different words. The browser is no fallback for another
failure, so a parcel does not change words with it.

## Track & Trace

CHAMP decides by airline whether its page loads `non-captcha.js`. [champTrack.ts](champTrack.ts) reads the airlines
for which it does; [Vietnam Airlines](../vietnam-airlines-cargo/README.md), [AZAL](../azerbaijan-airlines-cargo/README.md)
and [Icelandair](../icelandair-cargo/README.md) pass it their own code and prefix. `track_and_trace_config.asp` names
each airline's prefix.

- "Could not find AWB" and the waybill is an unknown one. An unsuccessful reply is inconclusive.
- A departure the station did not date is given its flight's day. Another undated event is left out.
- A station abroad can date an arrival after midnight with the flight's own day, before the flight left. It is moved to
  the next day where both countries keep one time zone.

## freight.aero

- [freightAero.ts](freightAero.ts) reads any airline the tracker lists; Biman passes its code and
  prefix. [TAROM Cargo](../tarom-cargo/README.md) reads it with its own.
- Its lookup is refused without a reCAPTCHA token.
- A refused token and an outage both answer with a bare server error page, so both are inconclusive.
- During the audio solver's pause only the checkbox is clicked. When it asks for a picture challenge instead, the
  lookup is never sent and the adapter reports a challenge.

## Notes

- Events are staged by their status label, as [statuses.json](statuses.json) says. Places are the station's name with
  its airport code, as "Dhaka (DAC)".
- Event times are the station's wall clock without a zone. The tracker orders events by sequence
  number, which the adapter follows.
- A booking only moves pieces onto a flight once the shipment is received: before the first
  departure it is accepted, after it in transit.
- A waybill delivered in parts is delivered once its delivered pieces reach its total, or a part
  says it is the total shipment. Until then the latest open stage leads.

## Numbers

A Biman air waybill is its prefix 997 and an eight-digit serial whose last digit is the first seven modulo 7; the
serial alone is accepted too. Another carrier's eleven digits can begin with 997 too, so detection only suggests Biman,
and recognition asks Track & Trace. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/biman-bangladesh/adapter.live.test.ts
```

The live test tracks the public sample in `numbers.json` on Track & Trace and, with `FLARESOLVERR_URL`, on freight.aero
through the browser service. `BIMAN_BANGLADESH_TRACKING_NUMBER` tracks another waybill, and
`BIMAN_BANGLADESH_UNKNOWN_NUMBER` checks freight.aero's not-found answer.
