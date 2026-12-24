# Jetpak fixtures

Replies of the tracking page's `bookinginfo` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads, with a synthetic
  recipient and sender, and a synthetic sender's address, door codes and reference the parser must not read.
- `not-found.json`: the empty body the tracker answers an invented reference with.
