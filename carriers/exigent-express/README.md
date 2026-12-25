# ExigentExpress

ExigentExpress (Exigentexpress - Transportes) is an express courier in Albergaria-a-Velha,
Portugal, on the postal register of ANACOM, Portugal's communications regulator. Its site is a
tracking portal with a client login. Select it explicitly to track a shipment by its twelve-digit
code, including leading zeroes.

## How it works

Its tracking page runs on the customer portal software that [Logisimple](../logisimple/README.md)
and [Transportes Rapex](../transportes-rapex/README.md) also run on, read by the shared reader in
[portal.ts](../logisimple/portal.ts) with ExigentExpress's host:

1. `direct`: one `GET https://exigentexpress.pt/pt/tracking?tracking={number}`, as the page's
   search form submits it. No cookie, token, CAPTCHA or browser is needed. The server renders a
   card headed `TRK#{number}` with the expected delivery and a table of scans, newest first.
2. `retry`: the request once more when it fails to reach the portal or hangs. The first try gets
   half of the budget, so the retry fits in the rest.

An unknown number gets "Não encontrámos correspondências para o código de envio" with the number,
read as not found only when it names the whole number asked; a notice or a card for another number
leaves the answer open. The page answers HTTP 200 either way, so a redirect or a 404 is a moved
route, and a firewall page or a 403 is a challenge.

## Notes

- Scans keep the page's wall clocks to the minute, with no zone. A warehouse is named by its town,
  which is kept; its code and contact details are not.
- The proof of delivery behind a delivered scan names who received the parcel; its signature and
  photo are not kept. Remarks are the staff's free text, of which only a weight the portal notes is
  read. The sender's reference and the progress bar are not kept.
- The estimate's day is kept until the delivery; its hour is not, as the page names no zone.
- Scans are staged by the shared wording rules, for the state's name and then for the sentence that
  explains it. A scan they do not read has no stage.
- The search form also links a page to reschedule or change the delivery, which the adapter does
  not open.

## Limitations

- The found card is read as the portal's layout, which other tenants show: no ExigentExpress
  shipment has been seen found, and ExigentExpress's own state names have not been seen. The live
  check covers the request and the not-found answer.
- No provider codes or offsets; a service or a weight only where the page names one.

## Numbers

No public page shows one of its shipment numbers. The form's placeholder examples are the portal
software's, shared with its other carriers, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`exigentexpress.pt/pt/tracking?tracking=<number>` (or `/en/tracking`) opens one shipment. The www
host answers 404, so only the bare host is read.

## Testing

`EXIGENT_EXPRESS_TRACKING_NUMBER=… EXIGENT_EXPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/exigent-express`
