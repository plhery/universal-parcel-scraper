# FennoRoad

FennoRoad shipments are tracked on its own tracker.

FennoRoad is a chain of Finnish transport companies, run by Fenno Road Oy from a terminal in
Vuosaari, Helsinki, that carries groupage and parcels to every postcode in Finland.

## Numbers

The tracker searches by waybill, package, order number or the sender's or receiver's reference. No
public page shows one, so there is no rule.

## How it works

The tracker is FennoRoad's tenant of KuljetusVelho, LogiSystems' shared track and trace, chosen by
`env=froad` in its address. Its page asks the same address with `ajax=1`, the action `TrackWaybill`,
the search type and the number as `query`, without a session or CAPTCHA, and reads the HTML fragment
it answers. The adapter asks for the waybill number in English and reads the shipment's events: date,
time, place and wording. A lookup that fails to reach the tracker or hangs gets one more try.

- The message "We couldn't find what you were looking for." (in Finnish "Hakemaasi lähetystä ei
  löytynyt.") is not found.
- A shipment without events has no history yet.
- A shipment whose waybill number is not the one asked for, or another message, is inconclusive.
  HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- [kuljetusvelho.ts](kuljetusvelho.ts) reads any KuljetusVelho tenant; another one changes only `env`,
  its provider name and its status map.
- Events carry no codes. The wordings of the example shipment in the page's script are mapped, in
  Finnish and English, and the shared wording rules stage the rest.
- The page shows an event's date and time without a zone, so they are kept as a wall clock.
- The order number and the references are not kept, nor the company of the chain that delivers, which
  the reply names without a carrier the catalog knows.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers FennoRoad.

## Links

The page fills its search from a `q` parameter and runs it; the catalog sends people to the tracking
page.

## Testing

Set `FENNOROAD_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/fennoroad`. The not-found check asks an invented number, or
`FENNOROAD_UNKNOWN_NUMBER` when set.
