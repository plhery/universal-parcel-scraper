# Tracopa

Tracopa parcels are tracked on its own tracker.

Tracopa is a bus company serving southern Costa Rica and David in Panama. Its parcel service carries
shipments on those lines.

## Numbers

Its tracker takes a guide number of digits. No public page shows a Tracopa number, so there is no
rule.

## How it works

The tracking page posts the guía as JSON (`E_ENC_BUSQUEDA_CONSULTA`) to `Servicios_encomiendas/Consultar_Guia`.
Its reCAPTCHA checkbox only enables the page's button; the route does not check it. The adapter posts the guía
alone, without a session or token, and reads the scans in the reply: their times, agencies and wording, and where
the page's rail puts the guía. A lookup that fails to reach the tracker or hangs gets one more try.

- An empty list is a guía the tracker does not hold: not found. The page words it "No se encontraron datos para
  el número de guía ingresado."
- A list whose steps have no time yet has no history.
- A row for another guía is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable
  tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them. When the latest scan's wording says nothing, the
  rail's stand sets the stage: at the origin agency is accepted, on the way in transit.
- A scan's time is a twelve-hour wall clock without an offset; it is kept as a 24-hour wall clock. A step dated
  "0" has not happened and is skipped.
- Each row also carries the server's `KEY` and `SECRET`; they are never read or kept.
- Tracopa's guías are short serial numbers, so an invented short guía can be someone's; the live check uses a
  far longer one.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads.

## Links

The tracking form posts its field, so there are no tracking links.

## Testing

Set `TRACOPA_TRACKING_NUMBER` outside the repository for a known guía and run
`npm run test:carriers:live -- carriers/tracopa`. The not-found check asks an invented guía, or
`TRACOPA_UNKNOWN_NUMBER` when set.
