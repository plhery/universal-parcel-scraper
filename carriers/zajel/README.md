# Zajel

Zajel (ZAJEL Courier Services) is a courier in the United Arab Emirates that carries parcels,
freight and on-demand deliveries within the Emirates and abroad, and delivers Emirates ID cards and
government documents. Tracked through the results page on zajel.com.

## How it works

1. `direct`: the two GETs the results page makes, without a session or CAPTCHA:
   - `https://zajel.com/api/track?q={number}&type=awb`, the tracking service: the shipment's
     number, its current status as a code and a label, its service and a timeline of fixed steps,
     each dated by its day once done;
   - `https://zajel.com/services/prepaid/api/shipments/tracking?referenceNumber={number}`, the
     booking service: the shipment's scans, each with a wall clock and the Zajel site that made it.
2. `retry`: one more try when the first fails to reach the site or hangs. The first gets half of
   the budget, so the retry fits in the rest.

- The tracking service's reply must name the requested whole air waybill; another is inconclusive.
- The page shows the booking service's scans in place of the timeline when there are any, and so
  does the adapter. When the booking service holds none or cannot be reached, the timeline's dated
  steps stand; a reply from it that the page could not read fails the lookup.
- The tracking service answers a number it does not hold with HTTP 502 and "Unexpected end of
  JSON input", and the booking service with HTTP 204. Only both together are not found. Any other
  502, or that one beside scans or a failed booking service, is a failure.

## Notes

- The scans' clocks have no offset; they are the UAE's wall clock, which the core dates by the
  scan's place or Zajel's home zone. The timeline's steps carry only their day; its delivery takes
  the time of day the proof of delivery gives.
- The current status is the one the tracking service names, by its code. "accept" is its timeline's
  code for "Out For Delivery". The booking service writes its statuses as words, which the page and
  the adapter turn into the same codes.
- The sender, the recipient, the weight, the destination country and, once the parcel is
  delivered, who took it are read from the tracking service, as the page shows them to everyone.
- The page blurs the addresses and phone numbers until the visitor types the recipient's phone
  digits. The replies hold them all the same, and the adapter leaves them, as it does the
  destination's coordinates, the delivery's notes, which the page never shows, and the signature
  images.

## Limitations

- No estimate, and no stated offset.

## Numbers

Public air waybills are EID, nine digits and Z, and EIT and seven digits, all for Emirates ID cards;
a booking guide shows ten digits. The placeholder on the tracking page is ZAJEL and nine digits.
Too few samples share a shape to claim it, so there is no rule. The samples and their sources are
in [`numbers.json`](numbers.json).

## Links

Tracking links carry the number as `q` on the results page with `type=awb`. With `type=mobile` the
page looks up a phone number instead, which the links do not read.

## Testing

`npm run test:carriers:live -- carriers/zajel`, with `ZAJEL_TRACKING_NUMBER` and optionally
`ZAJEL_UNKNOWN_NUMBER` set outside the repository.
