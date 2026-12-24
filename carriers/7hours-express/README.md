# 7 Hours Express

7 Hours Express, based in San Dimas, California, delivers parcels in the Los Angeles area the
same day or the next with its own fleet. Its site is 7hoursexpress.com.

## Retrieval

7 Hours Express's message to the recipient links its tracking page,
`api.7hoursexpress.com/tracking/?objectId=<order>`, which now redirects to the same page on
www.7hoursexpress.com. The page's script posts the order id and a language to the Parse cloud
function `queryOrderV2`, which stays on the api host, with the application id
the page gives every visitor and no session, token or CAPTCHA. The adapter sends the same
request in English and reads the order's rows: a date, a time, a wording and a note each.

- The order id is a case-sensitive record id of letters and digits, and a tracking number keeps
  it only in capitals, which the service answers as an invalid tracking number. So the adapter
  needs the tracking link (`trackingUrl`) and reads the id from it. A pasted link gives both, an
  id of letters alone included, which the link vouches for (`lettersOnlyIds`). For an id typed
  bare, `capabilityUrlFromTyped` builds the link from the id as typed. The id opens the order to
  whoever holds the link and no provider tracks it, so it is the link's token (`linkToken`): no
  universal provider is sent it, and without the link the parcel is not looked up.
- The catalog has no tracking link template, since a link built from the tracking number names
  the id in capitals. A saved tracking link opens the order.
- The function answers an id it holds no order under, in any letter case, with HTTP 400,
  code 141 and its own wording; that is not found. Any other refusal stays open.
- A known order without rows is listed without history.
- No public reply with rows is known, so the date and time are read only in a few explicit
  forms, and any other is a changed reply. The page shows them without a zone, so each row keeps
  its wall clock, dated on the carrier's Pacific clock.
- The page appears to list the rows oldest first: it draws its map from the last row with
  coordinates and keeps the last photo. Rows are ordered by their clocks, and rows of one clock
  in the reverse of the reply's order.
- A row's wording has a stage only once `statuses.json` records it.
- The page shows each row's note under its wording. A note names where the row happened, a town
  or a facility, and on a delivery where the parcel was left after " - ", as "Town - Door"; it is
  kept as written as the row's place, and where the parcel was left is the `delivery_note` too. A
  note with a digit, a comma or more than four words to a side is a remark, and follows the wording
  in brackets. The delivery photos and the driver's and delivery address's coordinates are never read.

## Limitations

- An order id typed bare in capitals, or in another case than the order's, names no order.
- The service also words its rows in Chinese, which the adapter never asks for.

## Numbers

The order id is six to 32 letters and digits, ten in the one known, the shape of any Parse
record id. Nothing in it is 7 Hours Express's own, so there is no detection rule; the link names
the carrier, or the reader picks it. As a link's token, its shape is no gap in detection for a
host to report.

## Testing

```sh
npm run test:carriers:live -- carriers/7hours-express
```

`SEVEN_HOURS_TRACKING_URL` checks another tracking link, and `SEVEN_HOURS_UNKNOWN_ORDER` another
unknown id.
