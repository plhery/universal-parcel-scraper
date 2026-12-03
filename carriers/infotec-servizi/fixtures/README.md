# Infotec Servizi fixtures

Replies of the tracking page's `tracking_proxy.php` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the item's code, the
  recipient, the movements' date, time, wording and coordinates, and the delivery certificate's link.
- `not-found.json`: the service's reply, `0`, for `ZZ00000001`, an invented number.
