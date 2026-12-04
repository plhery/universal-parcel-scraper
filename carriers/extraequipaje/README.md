# ExtraEquipaje

ExtraEquipaje ships parcels, unaccompanied baggage and removals from Canada to Latin America. Its website’s “Rastreo Colombia, Ecuador, Brasil” and “Rastreo Venezuela Aéreo” links open its tracking form on ControlBox; its Central American shipments go through another firm’s form.

## How it works

1. `direct`: one `POST https://cbone.controlbox.net/Extraequipaje/cbone/app/rastreo/rastreo.asp` with the form’s fields `nrogui={number}&Submit=Buscar&ffw=00001`, with no
   cookie, token or CAPTCHA. The server renders the guide’s page.
2. `retry`: one more request when the first fails to reach the form or hangs. The first gets half of the budget.

The request, the not-found answer, the page’s checks and the rows’ clocks are the platform’s, in
[`rastreo.ts`](../vimenpaq/rastreo.ts); [Vimenpaq](../vimenpaq/README.md#tracking-form) describes them.

## Limitations

- Each row keeps the wall clock the firm’s staff gave it, with no zone, and some rows have a date alone.
- Row comments, the weight and the pieces are not read. No location, estimate or service.
- None of the firm’s guides has been seen found, so its own wordings are not known: rows are staged by the shared
  wording rules. The live check covers the form and its not-found answer.

## Numbers

No public page shows one of its numbers, so there is no detection rule: parcels reach the firm by an explicit
carrier or a universal provider’s carrier name. The adapter takes 8 to 30 letters and digits with at least one digit.

## Links

The form posts the number, so no address opens one parcel.

## Testing

Set `EXTRAEQUIPAJE_TRACKING_NUMBER` (and `EXTRAEQUIPAJE_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/extraequipaje`.
