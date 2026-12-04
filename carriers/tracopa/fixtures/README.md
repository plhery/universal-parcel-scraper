# Tracopa fixtures

Replies of the tracking page's `Consultar_Guia` call.

- `found.json`: synthetic, in the layout of the fields the tracking page's script reads: the guía, each scan's time
  (or "0" for a step not yet reached), agency and wording, the latest-scan flag, the origin and destination agencies
  and the rail's stand. The real reply's `KEY` and `SECRET` fields are left out.
- `not-found.json`: the tracker's reply for `999999999999`, an invented guía.
