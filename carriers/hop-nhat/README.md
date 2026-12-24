# Hợp Nhất Express

Hợp Nhất Express shipments are tracked on its own tracking page.

Hợp Nhất Express (HNC) is a domestic and international express courier from Hanoi. It is on Vietnam's list of licensed postal enterprises.

## Numbers

Its waybills have 15 digits, as the tracking form's example and its app's examples show. New Post's older waybills
and other carriers' numbers have the same shape, so there is no rule. The tracker also answers the partner number a
shipment came in under, such as a UPS number, which stays UPS's. The public numbers are in `numbers.json`.

## How it works

1. `direct`: `GET https://hopnhat.com/track-and-trace/{number}`, the page the tracking form redirects to, without a
   session, key or CAPTCHA. The server renders it in Vietnamese.
2. `retry`: one more try when the first fails to reach the site or hangs; the first gets half of the budget.

- A number the tracker does not know comes back as HTTP 200 with a notice that the waybill was not found.
- The page must name the number asked; a page for another is a changed page.
- HTTP 429 is a rate limit, and another HTTP answer, such as a redirect, an unavailable site.
- Recognition makes the same request.

## Notes

- Each update has its time and offset, as "15:49 (UTC+07:00)", under its day, so updates are instants. Offices
  abroad are written at the same offset.
- Updates name their office: received into an HNC office abroad, moved out of one office to the next, received by an
  office, and handed to the recipient by name. The location is the town the office names in brackets.
- The page lists the updates twice, for wide and narrow screens; the wide one is read.
- The name a delivery gives is who signed, unless a staff number follows it: that is HNC's own courier.
- The box above the updates gives HNC's own waybill for a partner number, kept as `shipment_number`. Its masked sender
  and recipient, its dates taken and delivered and its state are not kept.

## Links

Tracking links open `/track-and-trace/{number}` on hopnhat.com.

## Testing

Run `npm run test:carriers:live -- carriers/hop-nhat`. The found check asks the first public number, or
`HOP_NHAT_TRACKING_NUMBER` when set outside the repository; the not-found check asks the tracking form's placeholder,
or `HOP_NHAT_UNKNOWN_NUMBER` when set.
