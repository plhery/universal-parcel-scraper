# JTS Express

JTS Express is an LTL and truckload carrier based in Carson, California. Its PRO numbers are tracked
through the classic PRO trace its site links.

## How it works

1. `direct`: one `GET http://tgif.jtsexpress.com/cgi-bin/wbprotrk?wbfb={pro}&wbscac=&idbutton=Trace`,
   as the trace's form sends it. It needs no cookie, key, CAPTCHA or browser. The host answers
   plain HTTP only. The page gives the PRO number, the parties and one row per status, oldest
   first.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The trace is `wbprotrk`, the PRO trace of the TGIF freight system, read by
  [wbprotrk.ts](../numark-transportation/wbprotrk.ts), which [NuMark Transportation](../numark-transportation/README.md)
  also uses.
- A PRO number without a bill is HTTP 200 with "Error: Bill not found" and the number back in the
  form. "Invalid Pro number" refuses a number shorter than five or longer than nine digits, and
  "Pro numbers are all numberic." one with a letter; the adapter sends only five to nine digits.
- The adapter keeps an answer only when its `Pro:` heading is the number asked.

## Notes

- The current tracking page uses a script widget that asks
  `trackingprod.jtsexpress.com/api/Tracking/GetTrackingDetails`, the service
  [Best Overnite Express](../best-overnite-express/README.md) is read through. It answers from the
  same records; the classic trace is linked from the same page and needs no second reader.
- A row gives a day without a clock. A delivery's row gives the driver's clock in and out, written
  without a leading zero before ten; it is dated by the out clock. These stay wall clocks in
  `local_time`: the page names no zone, and a shipment's terminals need not share one.
- A row's place is its origin terminal, else its destination terminal, kept as the trace writes
  it, such as "CARSON, CA.". A delivery names no terminal.
- The signature column gives a manifest number, or who signed for a delivery, so it is not kept.
  Of the parties only the consignee's town and state are kept, as `receiver_address`; the
  shipper, the debtor, an interline partner and the references stay behind.
- Wording the map does not know stays without a stage.

## Limitations

- No estimate, weight, service or proof of delivery.
- The trace also takes a partner's PRO number with the partner's SCAC; the adapter sends only
  JTS Express's own.
- Five to nine digits are shared by many carriers, so no rule claims them and preflight does not
  ask JTS Express. A PRO number reaches the adapter when it is filed under JTS Express or opened
  from a link to the trace.

## Testing

`npm run test:carriers:live -- carriers/jts-express` tracks the public sample in
[`numbers.json`](numbers.json), or the PRO number in `JTS_EXPRESS_TRACKING_NUMBER`, and an
invented one, or `JTS_EXPRESS_UNKNOWN_NUMBER`.
