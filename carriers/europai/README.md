# Europai

Europai Logistic & Transport GmbH, in Neuss, forwards goods between China and Europe, from collection in China to
delivery in Europe. Its site is europai.com.

## How it works

1. `direct`: one `POST http://8.218.8.156:8009/cms/tracking` with `{"order_numbers":["{number}"],"uuid":""}`, as the
   tracking page its site links on tghcms.yutengsoft.cc sends it, with no cookie, token or slider check: the page's
   config turns the check off. The page names that API base in its `/static/config.js`.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

The tracker is 宇腾 (yutengsoft) forwarder software, whose member system Europai's site also links as its customer
login. The request, the reply's checks and the reading of its rows are in [`yuteng.ts`](yuteng.ts).

## Notes

- A number the firm does not hold comes back as an empty list: only that is not found. An error object or a locked
  answer is inconclusive, and a reply whose waybills and pieces do not carry the number asked is refused.
- The page looks a waybill up by its own, customer or transfer number, and a piece by its own number; the adapter
  reads the rows of the waybill or piece that carries the number asked.
- Rows give no zone and are written at both ends of the route: each keeps its wall clock in `local_time`.
- The latest status, route, piece count, transit days and delivery proof are not read.

## Limitations

- No Europai shipment has been seen found: the found reply is read as the tracking page reads it, and rows are
  staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.

## Numbers

No public page shows a Europai waybill number, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits
and hyphens.

## Links

The tracking page searches the number in its fragment's `order` parameter. The page and its API are served over
plain HTTP only.

## Testing

Set `EUROPAI_TRACKING_NUMBER` (and `EUROPAI_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/europai`.
