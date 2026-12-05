# Fixtures

The replies are the JSON the Intelink platform's `POST /ord/order/guest/pod` answers for one number, as the adapter
asks it.

- `found.json` is synthetic, in the layout the platform's tracking page reads: an order to the United States with
  its tracking, waybill, transfer and reference numbers, its rows out of order and one repeated, and its times as
  epoch milliseconds. Numbers, places and clocks are invented. No order on the platform has been seen found.
- `not-found.json` is the platform's live answer for an invented number on 11000Miles' company.
