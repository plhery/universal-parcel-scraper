# GEODIS fixtures

- `out-for-delivery.json` — the `contenu` block of a shipment out for delivery: an active
  timeline step, two days of scans with agency names, a planned date, a parcel count and weight,
  and the sender, recipient, complementary-information and document blocks. Built to the
  endpoint's shape with a synthetic shipment number, sender and recipient. The values the
  adapter leaves out are placeholders the test looks for.
