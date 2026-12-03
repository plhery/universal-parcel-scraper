# Express One Montenegro fixtures

- `page.html`: a cut-down tracking page: the CSRF token, which is invented, and header name in its
  `meta` tags, the tracking form whose centre field offers the two centre codes, and the script
  that sends the token with each htmx request.
- `found.html`: synthetic, in the layout of City Express's fragment from the same software, with
  Montenegrin labels: the status, the shipment's details, then two parcels' scans newest first,
  each a clock, the depot and the wording, with scans the parcels share.
- `not-found.html`: the fragment for centre 499 001 and the invented eight digits `98765432`.

Numbers, towns, depots, postcodes, references and clocks in `found.html` are invented.
