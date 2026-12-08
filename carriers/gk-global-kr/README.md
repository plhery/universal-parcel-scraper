# GK Global

GK Global's site, gkglobal.co.kr, offers its customers a warehouse management system, GK WMS, and a
public tracker for its deliveries in Korea.

## How it works

1. `direct`: one `POST https://gkglobal.co.kr/invoice/tracking.php` with the form `num={number}`, as the tracking
   page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The tracker answers a JSON object after a few line breaks: `{page, total, records, rows}`. A number it does not
  hold has `records` 0, and the page says it has no delivery information: only that is not found. An empty answer
  is inconclusive, and any status but 200 is the route failing.
- The page lights one of four steps by the waybill's `level`: order received, driver assigned and loading, out for
  delivery and delivered. The adapter takes the parcel's stage from that level, and from the rows when the level is
  not one of the four. Rows carry levels of their own on another scale, so they are staged by their wording: the
  step, then the delivery status, by the carrier's map, then by the shared rules.
- Each row has a step, a time, a place and a delivery status. The adapter writes the step and the status as one
  description. Once the goods leave GK's depot the place column repeats the step or the status, which is then no
  place. Times are written `2024.11.20 07:36`, with no zone: each keeps its wall clock in `local_time`.
- The page heads the table with the waybill: an answer naming another number is inconclusive.

## Limitations

- The one public waybill is Coupang's documentation example. Rows between loading and delivery, and failed or
  returned deliveries, have not been seen.
- No delivery estimate or weight.

## Numbers

The form takes up to twenty digits and asks for them without hyphens. Coupang's courier-code table for sellers gives
GK Global waybills 11 digits, a length many carriers share, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 6 to 20
digits and leaves out spaces and hyphens.

## Links

The tracker answers only by POST, so no address opens one shipment.

## Testing

Set `GK_GLOBAL_KR_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/gk-global-kr`. The not-found check asks an invented number, or
`GK_GLOBAL_KR_UNKNOWN_NUMBER` when set.
