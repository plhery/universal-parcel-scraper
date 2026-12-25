# AVA Logistics

AVA Logistics, of AVA Transportes, Lda, is a road haulier in Chão de Couce (Ansião), Portugal, at
home and abroad. Its customer portal, logistics.avatrans.pt, links the tracking page from its home
page. Select it explicitly to track a shipment by its twelve-digit code, including leading zeroes.

## How it works

Its tracking page runs on ENOVO TMS's customer portal, which [Logisimple](../logisimple/README.md)
and other Portuguese couriers also run on, read by the shared reader in
[portal.ts](../logisimple/portal.ts) with AVA Logistics's host:

1. `direct`: one `GET https://logistics.avatrans.pt/pt/tracking?tracking={number}`, as the page's
   search form submits it. No cookie, token, CAPTCHA or browser is needed. The server renders a card
   headed `TRK#{number}` with the expected delivery and a table of scans, newest first.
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

- A public sample's card is the portal's layout, read as other tenants' are. Its "Entrada em Rede"
  scans, which the shared wording rules do not read, have no stage, and its "Aceite" reads as
  accepted.
- No provider codes or offsets; a service or a weight only where the page names one.

## Numbers

A Portal da Queixa complaint about AVA Transportes gives a shipment, listed in numbers.json, which
the tracking page shows; the returned fixture is its card. Twelve bare digits fit many carriers, so
there is no rule and detection never offers the carrier.

## Links

`logistics.avatrans.pt/pt/tracking?tracking=<number>` (or `/en/tracking`) opens one shipment.

## Testing

`AVA_LOGISTICS_TRACKING_NUMBER=… AVA_LOGISTICS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/ava-logistics`
