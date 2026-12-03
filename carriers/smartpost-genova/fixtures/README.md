# Smartpost Genova fixtures

Replies of Post Office Manager's `search_ajax.php`, which the tracking module's script asks with
`domain=smartpostgenova`.

- `found.json`: synthetic, in the layout the script reads: the site that produced the mailing with its town and
  coordinates, then the steps with their site, time, state, note and phase, one of them dated with the
  placeholder the page skips.
- `not-found.json`: the tracker's reply for `SPG0000000001`, an invented barcode.
