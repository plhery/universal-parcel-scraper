# Red Express

Red Express (ОсОО «РЭД Экспресс») carries road freight from Bishkek and Osh in Kyrgyzstan to Russian cities and to
marketplace warehouses there. Its site is redexpress.kg.

## How it works

1. `direct`: one `GET https://www.expresscargo.cloud/api/users/get_invoice?invoice={number}`, the request the
   tracking window on the home page makes. www.expresscargo.cloud is the firm's own system, whose sign-in page carries
   Red Express's name. No login, session or CAPTCHA.
2. `retry`: one more request when the first fails to reach the lookup or hangs. The first gets half of the budget.

## Notes

- `{"result": null}` is the answer for a number the firm does not hold; the window says Груз не найден.
- The reply is one waybill without rows: the window lists its cargo number, trip, status, where it is, where it is
  handed out, its estimated arrival and the firm's phones. A waybill whose `number_id` is another number is refused.
- The status is the parcel's latest text, staged by the shared wording rules. The place it is handed out is kept as
  the pickup point, and an estimate written as a day as the expected delivery. The trip, the current place and the
  phones are not kept: the reply dates none of them, and the phones are the firm's.

## Limitations

- No Red Express waybill has been seen found under a public number: the found reply is read as the window reads it,
  and no wording of the firm's own is mapped. The live check covers the route and its not-found answer.
- No history: the result is a summary.

## Numbers

Its tracker asks for the waybill number (номер накладной) without stating a layout, and no public number is known, so
there is no rule and detection never offers the carrier. The adapter takes 4 to 40 letters, digits and hyphens.

## Links

The tracker opens in a window on the home page, without a per-shipment address, so there are no tracking links.

## Testing

`RED_EXPRESS_TRACKING_NUMBER=… RED_EXPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/red-express`
