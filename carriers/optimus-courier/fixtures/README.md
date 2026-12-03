# Optimus Courier fixtures

Replies of the tracking page's `awb_track` action on `wp-admin/admin-ajax.php`.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the AWB, its status
  id and name, the recipient's town and county, the AWB's date and the scans' dates and titles. The script
  shows the dates as they come, so their layout here is an assumption.
- `not-found.json`: the tracker's reply for `9000000001`, an invented AWB.
