# Los Dorados Cargo

Los Dorados Cargo, in Corona, Queens, ships parcels from New York to Colombia. The “Rastrear guía” link of its website opens its tracking form on ControlBox.

## How it works

1. `direct`: one `POST https://losdorados.controlbox.net/app/rastreo/rastreo.asp` with the form’s fields `nrogui={number}&Submit=Buscar&ffw=00001`, with no
   cookie, token or CAPTCHA. The server renders the guide’s page.
2. `retry`: one more request when the first fails to reach the form or hangs. The first gets half of the budget.

The request, the not-found answer, the page’s checks and the rows’ clocks are the platform’s, in
[`rastreo.ts`](../vimenpaq/rastreo.ts); [Vimenpaq](../vimenpaq/README.md#tracking-form) describes them.

## Limitations

- Each row keeps the wall clock the firm’s staff gave it, with no zone, and some rows have a date alone.
- Row comments, the weight and the pieces are not read. No location, estimate or service.

## Numbers

The adapter takes 8 to 30 letters and digits with at least one digit, such as the guide numbers of three letters
and ten digits the firm’s app shows. There is no detection rule: parcels reach the firm by an explicit carrier or a
universal provider’s carrier name.

## Links

The form posts the number, so no address opens one parcel.

## Testing

Set `LOS_DORADOS_CARGO_TRACKING_NUMBER` (and `LOS_DORADOS_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/los-dorados-cargo`.
