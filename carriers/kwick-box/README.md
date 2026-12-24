# KwickBox

KwickBox is a Riyadh last-mile delivery and warehousing company. Its site, kwick-box.com, tracks shipments in a box on
its home page.

## How it works

1. `direct`: one `POST https://system.kwick-box.com/api/public/track` with `{"number": number}`, as the tracking box
   sends it, with no cookie, key or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold gets HTTP 400 with `shipmenT_NOT_FOUND`, "No shipment with the specified
  query": only that is not found. Another HTTP 400 answer, or any other status but 200, is inconclusive.
- The page draws the shipment's rows as a date and a status code. It titles five codes and shows any other as it is;
  the adapter stages the five by the page's titles and the rest by the shared wording rules.
- The page shows a row's date as the service writes it. A date with an offset is an instant; one without keeps its wall
  clock in `local_time`.
- The shipper and the delivery address are read. The weight and dimensions, which the page writes without a unit, the
  reference and the description are not.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and its date format
  is not seen. The live check covers the route and its not-found answer.
- A shipment that names a number and a reference, neither of them the number asked, is inconclusive.
- Rows have no place and no text beyond their status. No delivery estimate.

## Numbers

Its API reference gives a twelve-digit shipment number. Twelve digits are common to many carriers, so no rule claims
them and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier
name. The adapter takes 6 to 30 digits.

## Links

`https://www.kwick-box.com/<number>/` opens the home page with that number's shipment, which the page looks up when the
path is all digits. An unknown number leaves the page as it is, with no notice.

## Testing

Set `KWICK_BOX_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/kwick-box`. The not-found check asks an invented number, or
`KWICK_BOX_UNKNOWN_NUMBER` when set.
