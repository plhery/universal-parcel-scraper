# ADEx fixtures

- `page.html`: a cut-down tracking page with the script settings that carry the nonce, which is
  invented.
- `check.json`: the reply of the `adex_verify_pod_ids` check for `98765432101234`, an invented code.
- `not-found.json`: the reply of the `adex_get_order_history` lookup for the same invented code.
- `found.json`: synthetic, in the layout of the fields the page's script reads: a row per step,
  newest first, with a repeated one, each with the code, time, agency, wording, status code and
  delivery estimate.

Codes, agencies, wording and clocks in `found.json` are invented.
