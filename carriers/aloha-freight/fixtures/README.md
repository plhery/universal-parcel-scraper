# Aloha Freight fixtures

Replies of the portal's `shipments/lookup` call to `/portal/ajax.php`.

- `found.json`: synthetic, in the layout of the fields the portal's script reads: the status, the freight
  bill, the port, the vessel and voyage, and the sailing, unloading, appointment, delivery and arrival
  estimate dates, with the keyword echo the portal adds.
- `not-found.json`: the portal's reply for `99999901`, an invented number.
