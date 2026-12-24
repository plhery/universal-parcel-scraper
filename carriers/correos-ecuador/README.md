# Servicios Postales del Ecuador

Servicios Postales del Ecuador (Empresa Pública de Servicios Postales del Ecuador), which replaced
Correos del Ecuador, is Ecuador's national post. Gintracom delivers its parcels to the door within
Ecuador. Its Sí Postal tracker shows the history of a postal item in Ecuador, including the
sending post's scans for an item from abroad.

## Numbers

Servicios Postales del Ecuador gives items UPU S10 numbers ending `EC`, as its tracker's example
shows, and items from abroad keep the sending post's number. Generic postal detection handles
both, so no rule for Servicios Postales del Ecuador claims them and preflight never asks the
adapter. The adapter takes S10 codes with a valid check digit. The samples and their sources are
in [`numbers.json`](numbers.json).

## Retrieval

1. `direct`: `GET https://sipostal.serviciopostal.gob.ec/api-core/api/v1/public/shipments/<code>/tracking?page=1`
   with `Accept: application/json`, the public route the site's tracking page reads. No cookie,
   token or CAPTCHA is needed.
2. `retry`: an attempt that fails to reach the tracker, or hangs, is made once more within the
   budget. The first try gets half of the budget.

The reply says whether the code was found and repeats it, which must be the whole code, and lists
the newest scans, newest first, with the count of all of them. A scan has a day, a clock, its
wording, the office and country where it was made, and whether the item was in customs.

- `encontrado: false` with no scans is not found; a found code without scans has no history.
- A firewall or bot-check page, even with HTTP 200, or a 403 is a challenge and a 429 a rate limit.
  A redirect, a 404, a 503 and anything else in place of JSON mean the route moved or failed.

## Notes

- A guest gets the newest five scans; the full history is for the account the item is registered
  to, and the paging the page offers does not reach further without it. When the count of scans
  is larger than those returned, the result is marked `history_truncated`, so a consumer keeps
  the older scans it stored and a provider with the full history may fill it. The adapter does
  not sign in.
- A delivery's wording goes on with "Recibido por:", the receiver's name and their cédula, and the
  remark repeats them. The name is who signed. The adapter drops the cédula, cuts that part from
  the wording, leaves the remark and takes any run of ten digits or more out of every wording; the
  status map reads the delivery without them.
- "Despachado a oficina" names the office the item was sent to, while the scan's place is the one
  it left. "Proceso de revisión aduana - importación" ends with the kind of check. The map reads
  both by their start. A wording the map does not know on a scan the tracker flags as in customs
  is a customs stage.
- The place is the office, then the country. The sending post's scans name its country in ISO's
  style, "United States of America (the)"; the article is dropped. Receipt at Ecuador's office of
  exchange, an import's customs scans or a delivery in Ecuador give Ecuador as the destination.

## Clocks

The reply gives no offset. Mainland Ecuador keeps UTC−05:00 and Galápagos UTC−06:00, office names
do not say which, and the sending post's scans are on its own clock. Every scan therefore keeps
its wall clock in `local_time`, and a lookup dates it on a zone it deduces, its place first. The
clock comes to the second; the adapter keeps the minute, as the tracking page shows it.

## Limitations

- No ETA, weight, service, sender, addressee or proof of delivery.
- A guest sees only the newest five scans.
- Only an item from the United States delivered in Ecuador has been seen. Outbound items, returns,
  failed attempts and held items have not; their wording stays visible, staged by the shared
  wording rules where they can.

## Links

`https://sipostal.serviciopostal.gob.ec/tracking?q=<code>` opens the tracking page on a code.

## Testing

```sh
CORREOS_ECUADOR_UNKNOWN_NUMBER=<made-up S10 code> npm run test:carriers:live -- carriers/correos-ecuador
```

The test reads the public sample from `numbers.json` unless `CORREOS_ECUADOR_TRACKING_NUMBER`
gives another code.
