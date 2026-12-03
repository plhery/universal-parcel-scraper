# TDV Group fixtures

Answers of the tracking page's `Portal.xsjs?cmd=Localizar_ReservaExt` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the expedition's
  number, its steps' status code, wording, date and time, its attached documents and the partner link it
  can carry. The script shows the date and time as they come and does not say their format.
- `not-found.txt`: the tracker's HTTP 500 body for an invented code.
