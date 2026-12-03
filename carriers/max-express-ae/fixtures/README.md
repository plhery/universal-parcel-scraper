# Fixtures

Replies of `POST maxexuae.com/tracking/` with `trackno=<number>`, MAX Express's tracking page, trimmed to the
page's title, its body tag, the search form and the tracking panel.

- `not-found.html`: the page, with HTTP 200, for an invented number: the panel says "Invalid airwaybill or
  booking number".
- `delivered.html`: synthetic. No public MAX Express number is known, so its panel is the TSS Smart build's
  layout as FyNEX's tracker returns it, with an invented number, places, clocks and shipment details.
