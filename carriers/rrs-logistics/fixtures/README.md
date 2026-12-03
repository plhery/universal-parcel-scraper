# RRS Logistics fixtures

- `found.json` is synthetic, in the layout the order search page's script draws: the order's status and its rows,
  oldest first. It holds a name the page no longer shows and a repeated row.
- `not-found.json` and `unknown-number.json` are the order search's live answers, after a solved picture code, for
  two invented numbers.
- `refused.json` is the order search's live answer to a wrong picture code.
- `captcha-*.jpg` are pictures the order search served, named by the answer it accepted for each.
