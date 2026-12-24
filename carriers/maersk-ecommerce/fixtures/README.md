# Fixtures

The replies follow `GET /ecommerce/tracking/public/packages/{number}`, as the parcel page asks it.

- `in-transit.json` is a parcel Maersk carries in the United States and hands to Amazon. Maersk's
  scans state Central time's offset, Amazon's state UTC's. One of Amazon's scans is listed twice so
  the tests can show it is kept once. The client's order number and a code that is no
  name are present so the tests can show they are left out.
- `delivered.json` is a parcel DPD delivers in Austria. DPD's scans state no offset.

An unknown number is a 404 with an empty body, so it has no fixture. Numbers, clocks, places and
the client's details are invented.

The `trackyourparcel-*.html` files are TrackYourParcel's pages without their images, icons, scripts
and menus.

- `trackyourparcel-delivered.html` is the page of the archived link in `numbers.json` for order
  7655171001, with Yodel's name in place of a logo.
- `trackyourparcel-returned.html` is the page of
  <https://web.archive.org/web/20260806163120/https://trackyourparcel.eu/index.php?KC=260728221942872&AN=i1z1uu8uPvn>,
  a parcel nobody collected in Norway, sent back to the shop.
- `trackyourparcel-created.html` is the archived page of a parcel without scans, from
  `numbers.json`.
- `trackyourparcel-address.html` has the layout of a link with a `HASH`. Its numbers, name and
  address are invented.
