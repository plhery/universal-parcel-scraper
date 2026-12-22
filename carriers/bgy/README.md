# BGY

BGY (泉州跨进通, 泉州包裹云供应链管理有限公司, Quanzhou) sells China Post's international services and its own
lines to the US, Canada and Europe. Its site's tracking page answers a form, which the adapter posts.

## How it works

1. `direct`: one `POST http://www.bgygyl.com/track.aspx` with the form fields `documentCode` (the number) and the
   button's `btnSubmit`. The page answers without the view state its form also carries, so there is no first read.
   No cookie, token, captcha or account. The site serves plain HTTP only.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

- A summary that repeats the number asked with every other cell empty, and no rows, is the page's answer for a
  waybill it does not know, which is not found. The same empty summary with another number is indeterminate. A page
  without the summary or the history list is a changed site, and a non-200 reply is a moved route.

## Notes

- A found waybill's summary shows the shipper's reference instead of the number asked, so only the request binds
  the answer to the number. The adapter leaves the reference out.
- The summary's heading names the product line, kept as the service name. It also gives the onward number, kept as
  the delivery tracking number, the destination country, and the recipient, whom the adapter leaves out.
- Rows are a wall clock without a zone, a place and a text. The clocks are each scan's local time, so each row keeps
  its wall clock alone. The page does not say which way its rows run: on equal clocks the row the summary names as
  the latest comes first.
- Texts are often the delivering post's English wording. `statuses.json` records each text whole; others go through
  the shared wording rules.
- The waybills run in a dense sequence. A neighbour of the sample is another person's parcel, which the tests and
  notes never use.

## Limitations

- The tracking server, www.bgygyl.com, does not answer, so no parcel can be read.
- No delivery estimate, weight or sender.

## Numbers

The sample is KJT and thirteen digits, which no detection rule takes, and the adapter answers explicit selection for
any waybill of 6 to 30 letters and digits. The sample and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/bgy` tracks the public sample, or the number in `BGY_TRACKING_NUMBER`, and
checks an invented waybill, or the one in `BGY_UNKNOWN_NUMBER`, reads as not found.
