# Senpex

Senpex delivers on-demand and scheduled last-mile orders for businesses in US and Canadian cities.

## How it works

1. `direct`: the request the tracking page's script makes.
   `POST https://be-services.senpex.com/webservices/?service=GetPackDetailsByGuid&api_version=4&module=tracking` with a
   one-item JSON list: the id as `pack_guid`, `track_type` 2, what to include and the device fields the script adds to
   every call. The `Country` and `pcountry` headers name the market, `us` first and `ca` for an id the United States
   does not hold. No cookie, account or CAPTCHA.
2. `retry`: one more attempt when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- `code` "0" with an order is an answer. `code` "-378" ("Pack not found by guid") and "0" with no order are not
  found. Any other code is inconclusive: the service gives one when the request lacks a field it needs.
- The page draws one status line, `status_sender`, for the order's `pack_status`. The adapter stages it by the order
  statuses of Senpex's public API documentation and keeps the code as the provider code.
- The page asks for the order's history and does not draw it. The adapter reads it when it comes, in the layout of the
  documentation's order details: rows of a status code, a time and a name, oldest first. The order's status stands over
  the newest row.
- Senpex is a courier: from the pick-up the item goes straight to the drop-off, so "Item in transit" is out for
  delivery.
- History times have no zone and keep their wall clock in `local_time`.
- An entry that names an id of the kind asked, a GUID or a tracking code, must name the one asked.
- The sender, the courier with the phone the page shows, the recipient and the drop-off address are read. An order
  with several drop-offs has no single recipient. The pick-up address, the parties' phones, photos, prices and the
  order's contents are not read.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws, and the history layout
  comes from the documentation. The live check covers the route and its not-found answer.
- An order with no history returns its status alone.
- No place or delivery estimate.

## Numbers

The page's form asks for a tracking number and opens `/t2/<number>`. Senpex's documentation shows a tracking code of
lower-case letters and digits, and its other ids are an upper-case GUID, at times followed by the digits of a time. No
public page shows a real one, so there is no rule and detection never offers the carrier: orders reach it by an
explicit carrier or a universal provider's carrier name. The adapter takes 4 to 64 letters, digits and hyphens with a
digit. A GUID goes in capitals with its hyphens and anything else in lower case, since the library hands adapters
numbers in capitals without hyphens.

## Links

`web.senpex.com/t2/<number>` opens one delivery: the page's script looks up the id in its path.

## Testing

Set `SENPEX_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/senpex`. The not-found check asks an invented id, or `SENPEX_UNKNOWN_NUMBER`
when set.
