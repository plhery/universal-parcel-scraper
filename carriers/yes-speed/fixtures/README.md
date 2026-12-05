# Fixtures

The replies are the JSON `GET /prod-api/tmsbusiness/trackEvent/oms/hawbcode/v2?codes=<number>` answers on
www.yes-speed.com:84 for one number, as the adapter asks it.

- `found.json` is synthetic, in the layout the tracking page's script reads: a delivered air shipment from China to
  Mexico with its group, rail and rows, the rows out of order and one repeated. Numbers, places, clocks and the proof
  of delivery address are invented. No Yes-speed shipment has been seen found.
- `not-found.json` is the lookup's live answer for an invented number.
