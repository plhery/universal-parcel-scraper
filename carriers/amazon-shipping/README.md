# Amazon Shipping

Amazon Shipping (SWA) and Multi-Channel Fulfillment (MCF) parcels, tracked anonymously
through Amazon's public tracker. The number formats are shared with the account-only
[`amazon-logistics`](../amazon-logistics/README.md), so this carrier is never picked by
detection or by the user (`selectable: false`). A parcel reaches it only after the host
check proves the tracker knows it.

## How it works

1. `direct`: `GET {origin}/api/tracker/{number}` with the public tracking page as `Referer`
   (15 s timeout, 2 MB cap). The origin comes from the number's prefix
   (`core/catalog/amazon.ts`): `IT`, `ES` and `UK` have their own `track.amazon.*`
   host, `TBA`, `TBC`, `TBM` and `TBAU` use `.com`, every other European prefix uses `track.amazon.fr`.
   `track.amazon.com` is Amazon's North American tracker. Its page lists only the US, so the
   European tracker's list of sites (GB, IT, IN, FR, ES) leaves it out, and the European hosts
   answer not found for TBA parcels it knows. Canada and Mexico have no tracker host of their own.

Checks, before any history is read:

- A web page in place of the JSON: `ChallengeError` for Amazon's robot check, otherwise
  `IndeterminateError`. The tracker can answer HTTP 200 with its own page shell, which says
  nothing about the parcel; unknown ids get JSON. A reply that is neither is a `SchemaError`.

- `TRACKING_ID_NOT_FOUND` or `INVALID_TRACKING_ID` in `progressTracker.errors`:
  `AmazonShippingNotFoundError`. The tracker answers unknown ids with HTTP 200, not 404.
- `ERROR_INVALID_OFF_AMAZON_ORDER`: not found. The id belongs to an Amazon retail order that
  only the buyer's account can track, so the parcel stays with `amazon-logistics`.
- A tracking id echoed anywhere in the payload that differs from the request: `SchemaError`.
- `trackerSource` other than `SWA` or `MCF`: not found. A generic page proves nothing.
- Only `SHIPMENT_OLDER_THAN_SUPPORTED_AGE`: `AmazonShippingHistoryExpiredError`. The shipment
  exists but its history is gone; the `IN_TRANSIT` summary that comes with it is a
  placeholder, not movement. The host stores a history-expired marker and stops syncing.

## Notes

- Promotion from `amazon-logistics` needs a structured `SWA` or `MCF` reply. The check lives
  in the host ([`src/server/amazonShippingEligibility.ts`](https://github.com/plhery/delivery-tracker/blob/main/src/server/amazonShippingEligibility.ts))
  because it uses host observability and `HttpError`s. It runs again when a parcel is created
  or its carrier changes; a client-supplied carrier name is never trusted. Guessing
  optimistically would show an account-only parcel as trackable and then never update it.
- `progressTracker`, `eventHistory` and `addresses` arrive as JSON strings inside the JSON.
  An unparseable one is a `SchemaError`, never an empty success.
- The host narrows on both error classes with `instanceof`, so keep their names.
  `AmazonShippingHistoryExpiredError` extends `IndeterminateError`, not `NotFoundError`: the
  host's `isUnannouncedTrackingError()` treats any 404 as "not announced yet", the opposite
  of what expiry means.
- The tracker gives clocks without an offset in UTC, on every host: it promises US deliveries
  for 11 PM Eastern (3 or 4 AM UTC), the evening before in UTC and the same evening in every US zone.
  The number's prefix gives the `timezone` (default `Europe/Paris`) and the day of `expected_delivery`.
  `TBA`, `TBC`, `TBM` and `TBAU` numbers name a country but not the recipient's zone: they have no
  `timezone`, and their promise has a day only when every zone of that country reads the same date
  then. A clock that cannot be read keeps its text.
- `delivered_at` is the newest delivery scan's time. A delivered parcel has no
  `expected_delivery`, nor has one Amazon could not deliver or one going back: the tracker's
  summary then names no day, while the reply can still carry the missed promise.
- `DeliveryAttempted` is an attempt at the door, after which Amazon tries again: `failed_attempt`.
  `Undeliverable` is Amazon giving the delivery up, at the station or sorting centre after the
  attempts: `exception`, worded "Undeliverable" as Amazon's tracker does. Its summary reads "We
  couldn't deliver your package", and the
  [getTracking reference](https://developer-docs.shipping.amazon.com/apis/reference/gettracking)
  says the parcel goes back to the seller. `ReadyForReturn` starts that return: the way back,
  worded "Returning to sender", a scan of its own beside the arrival it shares a second with. So are
  the summary's `RETURNING_*` statuses, ahead of the undeliverable, damaged or refused parcel they
  carry back, and the scans after it. "Undeliverable" on the way back is the reason it goes back.
- Amazon Shipping's
  [event list](https://developer-docs.shipping.amazon.com/apis/changelog/launch-announcement-amazon-shipping-tracking-enhancement-ww)
  settles that a delivery on the way back is the parcel returned to its shipper, as the summary's
  `RETURNED_*` statuses are: only then is it `returned`. A delivery before the parcel has
  left the place that sent it back is the recipient's. The list also says that `ReturnInitiated` is only a label being made: it
  keeps the stage of the scan before it, like a customer's update.
- Amazon lists a scan again seconds later, at the same place with the same code and wording (an
  arrival and its return three times in 90 seconds). The first within two minutes stands for them.
- A scan's wording follows its event code. Out-for-delivery scans carry the string id of the
  delivery centre's arrival, so only in-transit scans take the arrival, sorting and departure
  wording. The final hub, "the final hub/delivery station" on Amazon's tracker, reads
  "Arrived at delivery center". The app identity policy requires the same instant and event
  code before updating a reworded or restaged stored scan. A scan an earlier release read on a
  local clock shows its stored row's wall clock under +00:00 and takes that row over.
- A delivery's `subReasonCode` names where the parcel was left, as Amazon's page does
  ("Delivered to the letterbox" for `DELIVERED_TO_MAIL_SLOT`): Amazon Shipping's documented
  [detail codes](https://developer-docs.shipping.amazon.com/apis/changelog/launch-announcement-amazon-shipping-tracking-enhancement-ww),
  written in upper snake case. The delivery scan's text is the status text.
- A failed attempt's or a given-up delivery's `subReasonCode` says why, in the same detail codes: the reason, after the
  words of their list, is the parcel's `waiting_reason` while it stands there. A scan keeps its own text, since the
  reply holds the code alone.
  A damaged parcel or an address that could not be located can be in the summary's `reasonCode` alone, as the page reads it.
- A departure scanned right after the out-for-delivery scan, within the hour and at the same
  station, is the van leaving with the parcel. It keeps the "Departed facility" wording but
  stays out for delivery, so the newest scan does not step back to in transit.
- Dates mix ISO-8601, RFC 2822 and US long form ("Aug 11, 2026, 4:31:56 PM"), so the adapter
  uses its own parser instead of a `core/time` helper.
- `DELAYED` / `LATE` map to `in_transit`: a delay is not an exception. Nor is it movement: a
  delayed parcel whose scans show only its label stays registered, with the delay as its status
  text.
- A customer's update (`CustomerUpdate`, `swa_rex_detail_updated_by_customer`) moves nothing,
  and can come before the pickup. It reads "Updated by the customer", keeps the stage of the
  scan before it (or `registered`) with `stage_source: 'none'`, and never sets the status.
- Events are deduplicated on (clock, location, code, description), sorted newest first and
  capped at 100. Shipment status comes from the summary's `trackingStatus`, `status` and
  tags, else from the newest event that classifies. A summary whose only signal is a
  `status` repeating the newest scan's event code defers to that scan. So does a summary
  saying delivered when no scan does: the tracker said so of parcels that had just left their
  pickup site and were scanned in transit for another day before their delivery scan.
- A parcel its seller brings to a sorting center or delivery station has no pickup scan: the
  receipt there (`Received`) right after the label is the acceptance, and a summary in transit
  over it defers to it.
- No universal-provider fallback: Amazon is the only source for these numbers.

## Limitations

- `addresses` gives `receiver_name` and `receiver_address`, `shipperDetails` (else the summary)
  the shop as `sender_name`, as the page's "Your order from …". A delivered parcel's
  `deliveryLocation` is its `delivery_note` in the page's words, and `recipientDetails` names who
  took it, as `signed_by`. A return's shop is not its sender and is not read. The recipient's
  contact and the proof-of-delivery image are never read. An event's `location` keeps its city,
  region, country and postcode; it also carries the street.

## Testing

`npm run test:carriers:live -- carriers/amazon-shipping` probes a wrong
number. Set `AMAZON_SHIPPING_LIVE_TRACKING_NUMBER` for a real shipment, plus
`AMAZON_SHIPPING_EXPECT_NOT_FOUND=true` or `AMAZON_SHIPPING_EXPECT_EXPIRED=true` when that
is the expected outcome.
