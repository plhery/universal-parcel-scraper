# Albatomi fixtures

- `page.html`: the home page's head and tracking form, cut from the page; its CSRF token is replaced with a
  placeholder.
- `not-found.json`: the reply of `/tracking-awb` for an invented AWB.
- `found.json`: synthetic, in the layout the page's script reads: `success` true, a status and a vehicle
  position (`position.coordinate`).
