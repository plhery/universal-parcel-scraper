# Expresso Lousaestradas

Expresso Lousaestradas is the goods transport service of Construções Lousaestradas Ribeiro, Lda, in
Vilar do Torno e Alentém (Lousada), Portugal. Its customer portal, expresso.lousaestradas.pt, has a
search form on its home page that opens the tracking page. Select it explicitly to track a shipment
by its twelve-digit code, including leading zeroes.

## How it works

Its tracking page runs on ENOVO TMS's customer portal, which [Logisimple](../logisimple/README.md)
and other Portuguese couriers also run on, read by the shared reader in
[portal.ts](../logisimple/portal.ts) with Expresso Lousaestradas's host:

1. `direct`: one `GET https://expresso.lousaestradas.pt/pt/tracking?tracking={number}`, as the
   page's search form submits it. No cookie, token, CAPTCHA or browser is needed. The server renders
   a card headed `TRK#{number}` with the expected delivery and a table of scans, newest first.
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

## Limitations

- The found card is read as the portal's layout, which other tenants show: no Expresso Lousaestradas
  shipment has been seen found, and its own state names have not been seen. The live check covers
  the request and the not-found answer.
- No provider codes or offsets; a service or a weight only where the page names one.

## Numbers

Two codes from Portal da Queixa complaints about Lousaestradas are kept in numbers.json for review:
its tracking page finds neither. The form's placeholder examples are the portal software's, shared
with its other carriers, so there is no rule and detection never offers the carrier. The tests use
made-up numbers.

## Links

`expresso.lousaestradas.pt/pt/tracking?tracking=<number>` (or `/en/tracking`) opens one shipment.

## Testing

`EXPRESSO_LOUSAESTRADAS_TRACKING_NUMBER=… EXPRESSO_LOUSAESTRADAS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/expresso-lousaestradas`
