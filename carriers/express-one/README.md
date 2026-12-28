# Express One

Express One Hungary, a domestic parcel courier. Tracked through its public tracking page.

## How it works

1. `direct`: one `GET https://tracking.expressone.hu/?plc_number={number}` with
   `Accept-Language: en`. The page is rendered on the server; it needs no cookies, key, account
   or browser. Its own language switch stores the choice in a session and redirects, so the
   adapter asks for English through the header instead and follows no redirect.
2. `retry`: one more try when the request fails to reach Express One or hangs. The first try
   gets half of the budget.

- The page never shows the parcel ID. Its link to the other language carries the number it
  looked up; that must be the requested number, otherwise `SchemaError`, and a page without
  the link is inconclusive.
- A number the tracker does not know returns HTTP 404 with the form, the number filled in and
  its "currently unavailable" notice: `NotFoundError`. The notice also covers parcels removed
  after 180 days and parcels the sender has not registered yet. Any other notice or status is
  inconclusive.
- Recognition makes the same request; the not-found answer is the only unknown one.

## Notes

- Stages come from the scan codes, not the wording: the page words them in English or
  Hungarian and has reworded several. `DLS`, the shipment's data entering the system,
  registers the parcel when only the sender's data came before it and is hub handling after a
  scan.
- A rescheduled delivery day (`E17`, `E40`, `E53`, `E82`, `E92`, `I27`), a pickup point chosen after a
  missed delivery (`E73`, `S07`) or the recipient's details corrected by customer service (`E63`,
  `E93`, `C03`) moves nothing, so the parcel keeps the stage of the scan before it; a corrected address puts
  one whose delivery was missed back in transit.
- A parcel sent back gets a second history under "Return history". Every scan in it is
  staged `returned`, including its final delivery to the sender.
- Times are wall clocks without an offset. Hub scans name their place, kept as the location.
- While a parcel is out for delivery the page gives the courier's window by its clock alone. It
  is read on the day the round started, in Hungary's time, until any scan follows the start of the
  round, as one may move the day.
- The progress rail repeats the history and is not read. Neither are the parcel's and the
  courier's stops on the tour, the signature or any notice beside the history.

## Numbers

Express One's tracker takes a parcel ID or barcode number, or a sender's reference or document
number together with the sender's five-digit company code. The adapter takes parcel IDs only:
twenty-four digits, whose last four usually repeat the destination postcode, and thirteen
digits, which the tracker shows on some parcels. Both are bare digit runs that other carriers
share. `express-one-1` only suggests Express One for twenty-four digits, and recognition asks it
beside the other carriers only for a parcel looked up from Hungary, and for any other once they
have all missed the number. No rule claims thirteen digits.

## Links

`tracking.expressone.hu/?plc_number={number}` opens one parcel.

## Limitations

- No delivery estimate before the round, no weight and no service.
- The page has a card for a pickup point, with a deadline and a locker's PIN. No parcel seen shows
  it, so it is not read.
- Reference and document-number lookups need the sender's company code and are not supported.

## Testing

`EXPRESS_ONE_TRACKING_NUMBER=... EXPRESS_ONE_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/express-one`
