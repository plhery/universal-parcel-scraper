# Avianca Cargo fixtures

Replies of the e-Tracking lookup `GetTrackingAwb`.

- `found.json`: synthetic, in the layout of the lookup's reply. Its waybill, flight and milestones are invented.
- `not-found.json`: the HTTP 500 reply for `729-99999992`, an invented waybill with a valid check digit.
