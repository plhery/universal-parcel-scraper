# CTC Express fixtures

- `found.json` is synthetic, in the layout the tracking page's script reads: rows with a status code, an ISO time
  and the station. It holds a driver assignment the page leaves out and a repeated row.
- `public-sample.json` is the tracker's live reply for a public consignment from `numbers.json`.
- `not-found.json` is the tracker's live answer, after a solved picture code, for an invented number.
- `refused.json` is the tracker's live HTTP 422 answer to a wrong picture code.
- `captcha-*.png` are pictures the tracker served, named by the answer it accepted for each.
