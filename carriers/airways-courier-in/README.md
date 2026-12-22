# Airways Courier

Select Airways Courier to track an Indian consignment through its public waybill page.
The page reports the canonical waybill and the reference together. The adapter requires
the lookup to match one of those whole values and verifies the waybill against the heading.

The history supplies a date for each scan and a clock in the delivery wording. The adapter
keeps those precisions and shows facility names with their contact details removed.

The shipping details give the consigner and consignee by name, the destination town and the
product. A lookup by reference also returns the waybill. The proof of delivery is a picture the
page loads by itself, which the adapter does not read; the words in brackets after a delivery's
clock stay in the scan's wording.

Set `AIRWAYS_COURIER_IN_TRACKING_NUMBER` and run
`npm run test:carriers:live -- carriers/airways-courier-in`.
