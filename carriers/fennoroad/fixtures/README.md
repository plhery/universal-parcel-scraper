# FennoRoad fixtures

Replies of the KuljetusVelho tracking page's lookup for FennoRoad's tenant (`env=froad`, `ajax=1`, `action=TrackWaybill`).

- `found.html`: synthetic, in the layout the tracking page's script reads: the identifiers' table, waybill number first,
  and the events' table with two heading rows, then each event's date, time, place and wording, oldest first. The
  wordings are those of the example shipment in the page's script, in Finnish and English, and "Delivered".
- `not-found.html`: the tracker's reply in English for `FRZZ00000001`, an invented number.
