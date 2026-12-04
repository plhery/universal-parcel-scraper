# Fixtures

- `not-found.json`: the lookup's reply for an invented number, as received.
- `found-synthetic.json`: an invented waybill in the layout the tracking page's script reads and the lookup gives
  (`data` rows of `code`, `msgCn`, `msgEn`, `date`, `time`, `week`; `ddInfo`, `tdInfo`): the undated first row, the
  booking row that names the waybill, a midnight clock, a repeated row, an estimate and a step not yet reached. No
  Equator waybill is public, so no real reply is kept.
