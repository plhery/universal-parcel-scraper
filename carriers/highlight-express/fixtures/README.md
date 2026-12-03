# Highlight Express fixtures

Replies of the Order Tracking plugin's `ewd_otp_get_order` action on `wp-admin/admin-ajax.php`.

- `found.json`: synthetic, the plugin's order templates as its default settings print them: the tracking
  graphic, the number, the order's name and notes, a custom field, and the statuses with their locations
  and times in the plugin's default layout. The order's name is left empty. The site's own settings and
  labels are not known.
- `not-found.json`: the tracker's reply for `HL0000000001`, an invented number.
