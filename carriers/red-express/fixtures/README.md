# Fixtures

Replies of `GET www.expresscargo.cloud/api/users/get_invoice?invoice=<number>`, the lookup the tracking window on
[redexpress.kg](https://redexpress.kg/) asks.

- `waybill.json` is synthetic: no Red Express number is public. It follows the layout the site's script,
  [9239-a69f18ad4526d688.js](https://redexpress.kg/_next/static/chunks/9239-a69f18ad4526d688.js), reads and
  draws: `result` with `number_id`, `flight_numder`, `status`, `country`, `adress`, `time` and `phones`, with an
  invented number, trip, wording, places, date and phone.
- `not-found.json` is the live reply for an invented number.
