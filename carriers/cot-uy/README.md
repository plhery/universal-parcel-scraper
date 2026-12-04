# COT Encomiendas

COT Encomiendas parcels are tracked on its own tracker.

COT Encomiendas carries envelopes and parcels on the COT bus lines between Colonia, Montevideo,
Maldonado and Rocha.

## Numbers

Its tracker's example is a code that starts with COT and a hyphen. No public page shows a COT number, so
there is no rule.

## How it works

The tracking page asks `api.cot.com.uy/api/v1/parcels/tracking` for the code, upper case and without spaces, in
its `codEnc` parameter, and reads the movements: each one's status, origin, destination and date. The adapter
makes the same request. A lookup that fails to reach the service or hangs gets one more try.

- A reply without movements is a code the service does not hold: not found. The page words it "Sin movimientos
  por ahora".
- A reply with `result` false is inconclusive. HTTP 400 with `ws.validation_error` is a code whose shape the
  service refuses: invalid input. HTTP 429 is a rate limit; another HTTP answer, an unavailable tracker.

## Notes

- The lookup needs no CAPTCHA or token.
- Replies carry no number. The service matches the whole code only, so a part of a code gets no movements.
- The service takes up to 50 letters, digits, hyphens and underscores; the adapter also asks for a digit.
- Movements carry no codes, so the shared wording rules stage them. A movement that names one terminal is placed
  there; one that names both is a leg between them and gets no place.
- The page reads a movement's date as a time the browser can parse. The parser keeps a time without an offset as a
  wall clock and refuses another form as unreadable.
- No public code answers, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

The tracking page reads the code from its field, not from its address, so there are no tracking links.

## Testing

Set `COT_UY_TRACKING_NUMBER` outside the repository for a known code and run
`npm run test:carriers:live -- carriers/cot-uy`. The not-found check asks an invented code, or
`COT_UY_UNKNOWN_NUMBER` when set.
