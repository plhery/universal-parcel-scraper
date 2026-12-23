# MBE Croatia

Mail Boxes Etc. Hrvatska runs the franchise network's shipping, packing and printing centres in Croatia. Its centres
ship with partner couriers, BOX NOW's lockers among them, under MBE's own tracking code: HR, the centre's four
digits, then two and ten letters or digits, written with two hyphens. A package of the shipment adds its two digits.

## How it works

1. `direct`: one `GET https://api.mbehub.it/tracking?trackingNumber={number}&countryId=HR`, the MBE network hub's
   tracking service, which mbe.hr's tracker calls from the browser.
2. `retry`: one more request when the first fails to reach the hub or hangs.

The hub is read by the client [MBE Italy](../mbe-it/README.md) uses; its notes on codes, clocks and couriers hold
here too.

## Notes

- Customers often have only the courier's number, which the hub finds as well as MBE's code. The reply then lists
  every package of the shipment, and the adapter reads the one that carries the number.
- BOX NOW's scans come as its API's codes, such as `new`, so they get the wording and stage BOX NOW's own adapter
  gives them. BOX NOW is named as the delivery carrier, and its tracker has the locker and the estimate.
- The hub reads BOX NOW's UTC clock as Italy's and turns it into UTC again, which leaves it an hour or two early.
  The adapter undoes this, so these scans have a `time`; BOX NOW's tracker gives the same instants. Other couriers'
  scans, SEUR's aside, keep their wall clock as `local_time`.
- A new BOX NOW parcel's place is its sender, which stays behind.
- No detection rule claims MBE Croatia's code or its couriers' numbers: ten digits are BOX NOW's and many other
  carriers' shape, and the code is an open gap in
  [`core/detection/gaps.json`](../../core/detection/gaps.json).

## Limitations

- No delivery estimate, weight or recipient.
- A shipment's other packages are not read under its code.

## Testing

`npm run test:carriers:live -- carriers/mbe-hr`, with `MBE_HR_TRACKING_NUMBER` set outside the repository to a code
or a courier's number. Without it only the unknown number is asked.
