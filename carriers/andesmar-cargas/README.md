# Andesmar Cargas

Andesmar Cargas is the parcel and freight arm of the Andesmar bus group from Mendoza, with more than
300 branches across Argentina. Tracked through the two services its tracking page asks.

## How it works

1. `direct`: a POST of the guide to `SeguimientoOnline`, under
   `https://andesmarcargas.com/PaginaAE/WebServices/SeguimientoOnline.asmx`, which returns the
   guide's row with its id, current state, service, recipient and destination. Then a POST of its
   letter, number and branch to `GuiaDetalleHistorico`, which returns its history. Both are the
   requests the page sends, with no session or credentials.
2. `retry`: one more try when a request fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- A guide is a letter, a four-digit branch and a number, written either way round ("R-5308-…" or
  "5308-…-R"). The search's row must be the whole requested guide; another guide is inconclusive.
- A guide the search does not find gets HTTP 500 with ASP.NET's generic "Error al procesar la
  solicitud.", the reply any failure gets, so it is inconclusive with `portal_not_found`, never not
  found. An empty search, which the page shows as "La Guía no existe", is no proof either.
- When the history service fails that way, the page shows the guide's state alone, and so does the
  adapter, as a summary.
- Detection does not offer the carrier, so preflight does not ask the adapter.

## Notes

- The current state carries no code, so its wording is mapped; history rows carry a code. The
  current stage comes from the state, else from the newest row.
- The page shows a state that opens with a notice of delays as "En viaje", and so does the adapter.
- History times are wall clocks with no zone, returned as `local_time` for the facade to date in
  Argentina.
- The recipient's name and the town the guide goes to are read. The invoice and the customer's own
  reference are not, nor the street and phone number of a history row, which the reply does not say
  whose they are.

## Limitations

- Receipts also print a fifteen-digit tracking number, which the page looks up separately. No
  public one is known, so the adapter takes guides only; enabled universal providers can answer
  the rest.
- No estimate, proof of delivery or delivery time apart from the last row.

## Numbers

The corpus holds a guide from Andesmar's API documentation. One guide cannot show the shape is
Andesmar's alone, and fifteen digits are a shape many carriers share, so there is no rule. The
sample and its source are in [`numbers.json`](numbers.json).

## Links

`/seguimiento?numero=<number>&tipo=guia` looks a guide up and `tipo=seguimiento` a tracking number;
the library reads the number from either address. Addresses with another `tipo` hold a remito or
order number, which the library leaves alone.

## Testing

`npm run test:carriers:live -- carriers/andesmar-cargas`, with `ANDESMAR_CARGAS_TRACKING_NUMBER`
and optionally `ANDESMAR_CARGAS_UNKNOWN_NUMBER` set outside the repository.
