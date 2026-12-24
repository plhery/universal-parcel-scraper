# Topnic

Topnic (Topnic Logistics Limited, Hong Kong) ships online shops' orders from China to the UK, the
US and Europe, with warehousing and fulfilment. Its site is topnic.com.hk.

## How it works

1. `direct`: one `GET https://oms-api.topnic.com.hk/api/delivery/tracking?trackingNumber={number}`, as the site's
   order tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- A number the service does not hold leaves `trackingEvent` null, which the page answers with "No tracking data
  found": only that is not found. A reply that is not a success, or any other HTTP status, is inconclusive.
- An unknown number starting with `TN` gets a server error instead, so it stays inconclusive.
- The page draws the shipment's rows newest first: a time, a status and the details. The status and the details make
  the row's text, and the rows take the shared wording rules.
- The page reads a row's time with the browser's date parser. A time with an offset is an instant; one without keeps
  its wall clock in `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and its time format
  is not seen. The live check covers the route and its not-found answer.
- A shipment that names its Topnic number or order number but not the number asked is inconclusive, so a lookup by
  another number the service knows the shipment by is too.
- Rows have no place. No delivery estimate or weight. The order number and the country it ships from
  are not read.

## Numbers

Topnic publishes no number format, and no public page shows one of its tracking numbers, so there
is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal provider's
carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

A topnic.com.hk link to `/order-tracking/<number>` names Topnic and opens that number's page. A link holding several
numbers is not read.

## Testing

Set `TOPNIC_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/topnic`. The not-found check asks an invented number, or
`TOPNIC_UNKNOWN_NUMBER` when set.
