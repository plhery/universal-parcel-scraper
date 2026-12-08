# Global Business

Global Business (全球快遞, Global Express Co., Ltd.), formerly 元本通運, is a Taiwanese courier in
the Global Business Group, whose main shareholder is Taiwan Taxi (55688). It runs same-day
couriers in Taipei and delivers parcels to homes across Taiwan with its own drivers. Its site is
global-business.com.tw.

## How it works

1. `direct`: `GET https://vip.global-business.com.tw/tracking/` for the page's ASP.NET view state, then a `POST` of
   the page's form back to it with the number, as its search button sends it. No cookie, login or CAPTCHA.
2. `retry`: one more attempt with a new page when the first fails to reach the tracker or hangs. The first gets half
   of the budget.

## Notes

- The page answers with the number in its search box and one of two blocks: the results, headed with the number, or
  "查無此筆資料" (no such data). Only the second, for the number asked, is not found. A page with neither block is
  inconclusive, and a results block headed with another number is too.
- The results are a table of statuses and times, newest first. Times are Taiwan's wall clock without a zone: each
  keeps it in `local_time`.
- Statuses are staged by the carrier's map, then the shared rules. The map knows the statuses seen on the tracker and
  the one the firm's booking manual names.
- The results have a place for an outsourced courier's number (T-Cat, Hsinchu or SF Express), which no public parcel
  has shown. It is not read.

## Limitations

- The one public number is a test booking that stopped at its first status. Deliveries, failed attempts and returns
  have not been seen.
- No location, delivery estimate or proof of delivery.

## Numbers

The tracker takes the consignment note number printed on the waybill, ten digits on the sample label, or the pickup
order number given when booking. Ten digits are a shape many carriers share, so there is no rule and detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 6
to 20 digits and leaves out spaces and hyphens.

## Links

The tracker posts its form, so no address names one shipment.

## Testing

Set `GLOBAL_BUSINESS_TW_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/global-business-tw`. The not-found check asks an invented number, or
`GLOBAL_BUSINESS_TW_UNKNOWN_NUMBER` when set.
