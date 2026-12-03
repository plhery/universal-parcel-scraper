# China Railway Express fixtures

- `found.json` is synthetic, in the layout the home page's script draws: one item with code 200 and its rows,
  oldest first. It holds an internal record naming a person, which the record for customers replaces, and a
  repeated row.
- `not-found.json` is the waybill search's live answer, after a solved picture code, for an invented number.
- `refused.json` is the waybill search's live answer to a wrong picture code.
- `captcha-*.jpg` are pictures the waybill search served, named by the answer it accepted for each.
