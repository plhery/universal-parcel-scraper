# OTS Chile

OTS Chile parcels are tracked on the Beartrack widget its tracking page embeds.

OTS Chile delivers online shops' orders the same day in 37 communes of the Santiago metropolitan
region, collecting them at midday, and connects with Mercado Libre and other sales platforms. Its
site is otschile.cl.

## Numbers

Its tracker takes the number from the order's confirmation e-mail or receipt, and the tracking
widget suggests six or more digits. Many carriers' numbers have that shape, and no public number is
known, so there is no rule. The adapter takes 4 to 20 digits.

## How it works

The tracking page embeds Beartrack's widget, a Next.js app on `tracking-widget.beartrackapp.com`. The adapter
opens the widget's page for the number, `/embed/tracking/<number>`, as the embedded widget does: with OTS
Chile's tracking page as the Referer, which is how the widget knows the operator, and the site's host as
`from`. The server puts the shipment component's props in the page's flight data, and the adapter reads them
from there: the number, an error kind, and the shipment with its events and Beartrack's status code. A lookup
that fails to reach the widget or hangs gets one more try.

- The widget's `not_found` answer for the number is not found.
- A shipment without events has no history yet.
- Props for another number, or an error the widget does not name, are inconclusive. Its `rate_limited` answer
  and HTTP 429 are a rate limit; its `unavailable` answer, another HTTP answer such as the redirect to
  `/forbidden`, and a block page are an unavailable tracker. Props it cannot find or read are a schema error.

The shared fetch and parse are in [beartrack.ts](beartrack.ts), for another operator that embeds the widget.

## Notes

- The widget shows only the operator's own shipments: another operator's number answers as not found, like an
  unknown one.
- Events and the shipment's state are staged by Beartrack's published status codes. A return under way is an
  exception and only a completed return is returned. A code the table does not list is staged by its words.
- Event times are instants, kept as given.
- The receiver, the address, the driver's position and arrival estimate, each event's note and the support
  phone are not read.
- The widget allows 30 searches a minute from one address.
- Beartrack also documents an open lookup, `api.beartrackapp.com/api/v1/v2/packages/find/<number>`, across
  operators unless `logisticCompanyId` names one. OTS Chile's id is not known, so the adapter uses the widget.
- No public number is known, so the found page is synthetic, in the layout of the widget's own answer, and no
  rule offers OTS Chile.

## Links

The tracking page reads no number from its address, and the widget's shipment pages are on Beartrack's domain,
so there are no tracking links.

## Testing

Set `OTS_CHILE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/ots-chile`. The not-found check asks an invented number, or
`OTS_CHILE_UNKNOWN_NUMBER` when set.
