# Hopexpress

Hopexpress parcels are tracked through the lookup its tracking page makes.

Hopexpress, HOPEXPRESS DOO of Belgrade, is a Serbian courier that delivers parcels within
Belgrade only.

## Numbers

Its tracking page takes a shipment code of twelve characters; the field's example is `CE` and ten
digits. No public page shows a real code, so there is no rule.

## How it works

1. `direct`: one `POST https://www.hopexpress.rs/pracenje-posiljaka` with `ajax=yes`,
   `task=search` and `data[package_tracking_search]={code}`, as the page's script sends the code in
   capitals. It needs no cookie, token or browser. The JSON reply, served as HTML, carries the code,
   a summary as HTML and the scans, each a clock and a wording.
2. `retry`: the request once more when it fails to reach the site or hangs. The first try gets
   half of the budget, so the retry fits in the rest.

- An unknown code is `{"flag":false}` with the notice "Posiljka ne postoji.", read as not found.
  Any other refusal is inconclusive, and so is a reply for another code.
- A known code without scans has no history yet.
- The page answers every code with HTTP 200: a 429 is a rate limit, a 403 or a bot check a
  challenge, and a redirect or a 404 a moved route.
- Recognition makes the same request.

## Notes

- The site runs D Express's tracking theme on its own tracker: a D Express code is not found on
  it. Scans are staged by [D Express](../d-express/README.md)'s wording map, else the shared
  wording rules.
- Scan times are wall clocks with no zone and stay `local_time`.
- The recipient's masked name is read from the summary, and the masked address with the town
  under it. The fiscal receipt link and the recipient's service panels are not read.
- No public code is known, so the found reply is synthetic, in the layout the page's script reads,
  and no rule offers Hopexpress.

## Links

The page's script reads the code from the last part of its address,
`/pracenje-posiljaka/{code}`, and the form's button opens that address.

## Testing

Set `HOPEXPRESS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/hopexpress`. The not-found check asks an invented code,
or `HOPEXPRESS_UNKNOWN_NUMBER` when set.
