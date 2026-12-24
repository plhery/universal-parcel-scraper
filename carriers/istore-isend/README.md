# iStore iSend

iStore iSend (Store & Send Logistics Sdn. Bhd.) runs e-commerce fulfilment centres in Malaysia,
Singapore and Thailand and hands the orders it packs to local couriers. Its site is
istoreisend.com.

## How it works

The tracking page takes a warehouse order number as `order_no` and asks an open JSON service on
the site, without a session, for the order's records. A record dates the order's submission and
the start and end of its warehouse processing by day, names the warehouse, and gives the courier
and the courier's number it left under. The page then asks the same service for that number's
courier scans, which the service builds from a file it keeps per number. The adapter makes both
requests as the page does and reads the warehouse steps and the courier's scans into one history.

## Numbers

The one public order number is twelve digits, a shape many carriers share, so there is no rule.

## Notes

- The service matches more than whole order numbers, so the adapter asks only about six digits or
  more and keeps only records under the whole number asked.
- An empty record list is the page's own invalid-order answer and reads as not found.
- Without a courier file the service answers with a PHP warning and `false`; the order then has its
  warehouse steps alone, as on the page.
- The courier's scans are read in the shape the page's script reads: a delivery status and dated
  rows, a repeated wording shown once at its newest clock. No public order still has a courier
  file, so that shape has not been seen filled.
- A collection names who collected the parcel: the name is `signed_by`, and the scan does without it.
- The shop whose stock the warehouse holds is the sender.
- The record names the courier by the service's own short code, not a catalog carrier, so the
  courier's number is kept without a carrier for a hand-off.
- Warehouse days and scan clocks have no zone and stay local times.

The page also finds an order by its document number with the last four digits of the recipient's
phone, which the adapter does not use.

## Testing

Supply `ISTORE_ISEND_TRACKING_NUMBER` and `ISTORE_ISEND_UNKNOWN_NUMBER` privately:

```sh
npm run test:carriers:live -- carriers/istore-isend/adapter.live.test.ts
```
