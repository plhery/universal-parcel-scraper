# JAS-FBG

JAS-FBG shipments are tracked on its own tracker.

JAS-FBG, from Katowice, distributes general cargo and pallets across Poland and forwards road, air and sea freight.

## Numbers

Its help pages describe its waybill numbers as ten digits, a shape many carriers share, so there is no rule. The
adapter takes 6 to 30 letters and digits.

## How it works

The public waybill page, `parcel.jasfbg.com.pl/pubtracing.aspx`, is an ASP.NET form. The adapter reads the page for
its form state, then posts it back with the number and the search button, as the page does, with no session or
cookie. The answer is the same page with the number in the search box, the current status and its date, and a
history table of a date and a status per row. Statuses are Polish words without codes and are staged by their
wording. A lookup that fails to reach the tracker or hangs gets one more try.

- A page for the number with an empty status and no status in its history is not found: it is the page the
  tracker shows before a search.
- A page with another number in the box is inconclusive.
- A redirect, a missing page or a page without the form is an unavailable tracker, a verification page a
  challenge, and HTTP 429 a rate limit.

## Notes

- The found fixture is synthetic, built on the page's own status and history markup: no public number is known.
- The page states no order for its history; the adapter sorts it newest first. Dates carry no offset and are kept
  as wall clocks.
- A shipment the tracker holds without any status would look like an unknown number.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Set `JAS_FBG_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/jas-fbg`. The not-found check asks an invented number, or
`JAS_FBG_UNKNOWN_NUMBER` when set.
