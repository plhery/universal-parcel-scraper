# JTS Express

JTS Express is an LTL and truckload carrier based in Carson, California. Its PRO numbers are tracked
through the lookup its tracking page's widget makes.

## How it works

1. `direct`: one `POST https://trackingprod.jtsexpress.com/api/Tracking/GetTrackingDetails`
   with the body `{"trackingType":"PRO","trackingNumber":"{pro}"}`, as the widget on
   `jtsexpress.com/shipment-tracking/` sends it. It needs no cookie, token, key or browser. The
   JSON reply holds one shipment, its parties and its scans, oldest first.
2. `retry`: one more try after a lookup that fails to connect or hangs. The first try gets half
   of the budget.

- The widget is the one [Best Overnite Express](../best-overnite-express/README.md) uses, with the
  same script and reply, so both carriers are read by
  [trackingprod.ts](../best-overnite-express/trackingprod.ts). Its notes on clocks, places, the
  parties and the delivery apply here too.
- A PRO number without a shipment is HTTP 200 with the error `BADPRONBR` and the number asked.
- The service pads a shorter number with zeros, so the adapter sends only eight or nine digits,
  padded to nine, and keeps a reply only when its `proNum` is the number asked.
- Recognition makes the same request.

## Notes

- A place is a terminal's town with its state, as "CARSON, CA.". A pickup's row may give
  "PICK UP" instead, which is not a place.
- The classic TGIF trace on `tgif.jtsexpress.com` still answers from the same records with days
  only. The library reads the PRO number from a link to it.

## Limitations

- No sender, weight or service.
- The widget also finds shipments by bill of lading, purchase order or pickup number; the adapter
  tracks only the PRO number.
- Eight or nine digits are shared by many carriers, so no rule claims them and preflight does not
  ask JTS Express. A PRO number reaches the adapter when it is filed under JTS Express or opened
  from a link to the classic trace.

## Testing

`npm run test:carriers:live -- carriers/jts-express` tracks the public sample in
[`numbers.json`](numbers.json), or the PRO number in `JTS_EXPRESS_TRACKING_NUMBER`, and an
invented one, or `JTS_EXPRESS_UNKNOWN_NUMBER`.
