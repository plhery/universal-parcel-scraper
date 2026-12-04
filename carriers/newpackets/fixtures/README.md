# Fixtures

- `not-found.json`: the lookup's reply for an invented number, as received: an entry naming the number with no
  summary and no rows, which the page shows as "Not found".
- `found-synthetic.json`: an invented parcel in the layout the tracking page's script reads (`bean` with
  `tracking_status`, `tracking_status_text` and `tracking_remark`; `detail` rows of `tracking_time` and
  `tracking_remark`): a clock without seconds, a repeated row and a row without a time. No NewPackets number is
  public, so no real reply is kept.
