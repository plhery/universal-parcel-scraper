# Steadfast Courier

Steadfast Courier delivers merchants' parcels across Bangladesh, most with cash on delivery.

## Retrieval

Steadfast's tracking page opens a parcel only from the private code in the recipient's text
message: the message links `steadfast.com.bd/tl/<code>` (or `/t/<code>`), and the tracking form
takes the same code. With a tracking code, `/t/` and `/tl/` answer that the link is not available,
and `steadfast.com.bd/track/consignment/<code>` answers "Consignment not found!" for every code.
The adapter opens the link's page, in English, with no session, form or CAPTCHA, and reads the
tracking code it heads, its badge and its rows.

- The private code opens the parcel to whoever holds the link and no provider tracks it, so it is
  the link's token (`linkToken`): a pasted link gives the number, the code in capitals without its
  hyphens and underscores, and keeps itself as `trackingUrl` for the lookup, which needs it. No
  universal provider is sent the code. For a code typed bare, `capabilityUrlFromTyped` builds the
  link from the code as typed, since the page matches its letter case.
- A tracking code typed beside a link must be the one the page heads; a link to another parcel
  asks for the right link. When the number is the link's code, the page's tracking code is the
  result's `canonical_tracking_number`.
- A link Steadfast never sent, or one that expired, answers HTTP 404 with "This link is not
  available"; that is not found. A rate limit answers HTTP 429.
- Rows are listed newest first with a clock in Dhaka and no zone, so each keeps its wall clock.
  A row's stage comes from `statuses.json`'s wordings: a hub's name and the dispatch or sorter
  vary. "Received at" rows name the hub as the row's place; "sent to" rows name where the parcel
  goes next and give no place. A rider's note and the notices about lots, cancellation requests and
  resends keep the stage of the row before them. Once a parcel is listed to go back, its later
  moves are the trip back to the merchant.
- The badge beside the tracking code gives the stage of a page without rows.
- The page also shows the recipient's name and address, the sender, the weight and the rider the
  parcel is assigned to, with their phone; the rider is read once the parcel has been out for
  delivery. The recipient's phone, the invoice and the cash to collect are not read. Rows stating
  the sender's changes to the address, phone or cash, and a rider's note that quotes a phone
  number, are left out.

## Limitations

- A tracking code without its link opens nothing, and the merchant API and the Steadfast app need
  the merchant's keys or account.
- The page shows no estimated delivery or proof of delivery.

## Numbers

Steadfast tracking codes come in two layouts. Older consignments have eight to eleven
hexadecimal characters; newer ones are `SFR`, the creation date as two-digit year, month and
day, `ST` and nine hexadecimal characters. `steadfast-1` claims the newer layout. Short
hexadecimal codes are too generic to claim. Older addresses, `steadfast.com.bd/t/<code>` with a
hexadecimal code and `steadfast.com.bd/track/consignment/<code>`, carry the tracking code, and the
library reads it from them.

## Testing

```sh
npm run test:carriers:live -- carriers/steadfast
```

The live test opens an archived text-message link from `numbers.json`. `STEADFAST_TRACKING_URL`
checks another link, with `STEADFAST_TRACKING_CODE` for the tracking code its page must head.
