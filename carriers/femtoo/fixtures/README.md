# Fixtures

- `not-found.json`: the lookup's reply for an invented number, as received: `code` 200 with an empty `data`, which
  the page shows as 未查询到数据 ("no data found").
- `found-synthetic.json`: an invented order in the layout the tracking page's script reads (`preBillCode`,
  `statusMsg`, and `traces` rows of `time`, `location` and `description`, newest first): a clock without seconds, a
  repeated row and a row without a time. No Femtoo number is public, so no real reply is kept.
