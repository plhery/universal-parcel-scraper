# ESPOIRER fixtures

Replies of `www.console.espoirer.com/prod/other/status`, the service the tracking page at
[console.espoirer.com/express-tracking](https://www.console.espoirer.com/express-tracking) posts numbers to.

- `found.json`: synthetic, in the layout the page's script
  ([express-tracking/page.bdc4d467.js](https://www.console.espoirer.com/static/js/async/express-tracking/page.bdc4d467.js))
  reads: a record per number with its customs times and its `orderTrackVoList` rows, each a status code and a time.
  Its address, phone, reason and signer are invented placeholders the adapter never reads.
- `not-found.json`: the reply for `E00000000017`, an invented number.
