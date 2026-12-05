# Fixtures

The replies are the JSON `POST /index/tracking.html` answers on www.bctxtr.com for one number, as the adapter asks it.

- `found.json` is synthetic, in the layout the tracking page's script reads: a sea freight order with its order,
  waybill and customer numbers, its rows out of order and one repeated. Numbers and clocks are invented. No BCTX
  order has been seen found.
- `not-found.json` is the lookup's live answer for an invented number, which holds no number.
