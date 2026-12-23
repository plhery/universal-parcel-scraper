# Intereuropa fixtures

- `registered.html` is a synthetic order on the page's live layout, with the two statuses and the place a current order
  shows.
- `without-status.html` is the page's live answer for a public order recorded in `numbers.json`: a piece's barcode and no
  status.
- `not-found.html` is the page's live answer for an invented number.

The form's `__VIEWSTATE`, which the adapter does not read, is emptied.
