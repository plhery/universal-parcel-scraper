# OCASA

OCASA is an Argentine logistics and courier company that delivers many Mercado Libre parcels.
OCA, the separate `oca` carrier, is a different company with its own tracker. Tracked through
its tracker's own lookup.

## How it works

1. `trawl`: the browser service opens the tracker's page,
   `tracking.ocasa.com/seguimiento?numero=<number>`. The page gets an invisible reCAPTCHA
   Enterprise token and posts it with the number in its address to `api/tracking/search`. The
   service hands back that reply, which is JSON.

- The API answers a token it does not accept with HTTP 400, which is a challenge. So plain HTTP
  finds nothing, and OCASA is not asked when a number without a carrier is recognized.
- A number the tracker does not hold comes back alone in an otherwise empty reply, which is the
  only missing shipment. A reply that names a sender, a recipient, an address or the shipment behind
  a package without an event is a shipment without history. Rate limits and other HTTP errors keep
  their own failure kinds.
- The reply must name the number asked. For an `EC2` or `EC3` number it names the Mercado Libre
  shipment behind it instead, eleven digits, which becomes `canonical_tracking_number`. The browser
  service hands back only the reply to a request for the whole number asked, so the two belong together.

## Notes

- The page asks in Spanish or in English, by the language it picks for its visitor, and the reply
  comes in that language. [status.ts](status.ts) knows both.
- Each event has a clock, a heading, a sentence, a state and a motive. The clock is Argentine wall
  time without an offset and stays `local_time`. The sentence is the description, or the heading
  when there is none. The state and its motive are the provider code, as `POD/Z4`.
- The sentence, then the code, then the heading stages an event, and wording the map does not know
  goes to the shared wording rules. A visit without a known motive has no stage by its code. A
  shipment OCASA closed without delivering, sending the buyer to the shop, is an exception.
- A return under way is an exception, and the scans after it are the trip back: a delivery among
  them is the parcel returned to its sender.
- The reply also holds milestones. The page shows them only when there are no events, and so does
  the adapter, with the names the page gives their states.
- The delivery sentence names whoever took the parcel. It is kept, its stage is read without the
  name, and the header's receiver is the signatory. Sentences lose ID and phone numbers. The centre
  of an event is a code that is the same for every scan of a shipment, so events have no location.
- While the round is under way, the hours its sentence gives, "de 9 a 18 horas", are the delivery's
  slot on that day. The country is the last part of the address.
- For a swap, the page shows the collection of the old article beside the delivery of the new one.
  Only the delivery is read.
- The tracker holds a Mercado Libre shipment number only when OCASA handled the shipment: its
  events are OCASA's own scans.

## Limitations

- No delivery estimate before the day of the round, and no weight, service name, proof of delivery
  or instants.
- The tracker needs the browser service, and Google decides whether its address gets a token the
  API accepts.
- The tracker does not keep every shipment: some it showed before come back as unknown numbers.

## Numbers

OCASA's tracker answers several layouts. `EC2` or `EC3` followed by two to four letters and six
to eight digits, thirteen characters in all, appears in archived lookups, and the tracker shows
the Mercado Libre shipment behind it. No other carrier's numbers take that form, but no OCASA
page explains the code and it may come from Mercado Libre, so `ocasa-1` suggests OCASA for it
with low confidence. Eleven digits are Mercado Libre shipment
numbers, which other carriers deliver too and whose shape many carriers share, so no rule
claims them. Eighteen digits, a run of zeros and a shorter number, also appear on Mercado Libre
shipments, and other carriers' numeric numbers share that shape. Three letters and ten digits
starting `ECO`, `TCF` or `PST` were also looked up; `TCF` came from one merchant's shipments,
the others are unexplained, and `PST` numbers fall inside Bulgarian Posts' `PS` rule, so none
of them gets a rule. A number filed under OCASA reaches the adapter, which takes ten to twenty
letters and digits. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

`tracking.ocasa.com/seguimiento` takes the number as `numero` or as the last part of the path, and
looks it up by itself. The library also reads the number from older links, which send it as
`airbillnumber` to `Tracking/index`, `TrackingOnline/index` or `tracking.aspx` on the same host.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/ocasa/adapter.live.test.ts
```

The live test tracks a public sample in `numbers.json` through the browser service at
`FLARESOLVERR_URL`; `OCASA_TRACKING_NUMBER` tracks another shipment.
