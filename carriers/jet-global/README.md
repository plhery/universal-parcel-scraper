# Jet Global Logistics

Jet Global Logistics (捷通物流) runs road freight between Hong Kong, Zhuhai and Macau, warehousing and local
delivery in Macau and Hong Kong, and delivers online orders. Its site is jetft.com.

## How it works

1. `direct`: one `POST https://www.jetft.com/getTacking` with the number as `orderArr[]` and `type=cn` in a multipart
   form, as the tracking page sends it, with no cookie or token. The request must accept JSON: without that header
   the server answers with an HTTP 500 error page.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `code` 1 with 查询数据为空 ("the query found nothing") is not found. Other refusals and malformed replies are
  errors.
- The reply lists one order per number; the adapter reads the order whose `ref_no` is the number, or the only one.
- Rows come grouped by day under `deliveryStatus`. Each keeps its day and time as a wall clock in `local_time`, its
  description without the page's markup and its state code. The page names two states: 104 is the completed delivery
  and 105 a delivery exception. Other rows are staged by the shared wording rules.
- An order SF Express delivers carries its SF number in `sf_no`; the adapter names SF Express as the delivering
  carrier with that number.
- The page's delivery window is not read.

## Limitations

- No JET parcel has been seen found: the found reply is read as the tracking page's script draws it. The live check
  covers the route and its not-found answer.
- No place or weight.

## Numbers

JET's own waybills start `JET20`, and the tracker also takes the shippers' order numbers. No public page shows one, so
there is no rule and detection never offers the carrier. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

`jetft.com/tracking.html?order=<number>` looks the number up, and the library reads the number from that address.

## Testing

Set `JET_GLOBAL_TRACKING_NUMBER` (and `JET_GLOBAL_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/jet-global`.
