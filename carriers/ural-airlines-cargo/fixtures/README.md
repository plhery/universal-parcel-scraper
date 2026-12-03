`found.json` is synthetic: an invented air waybill in the layout the tracking page's script reads from
`GET /api/cargo/262-<serial>` (`data.shipment` with `mawb`, `origin`, `destination`, `latest_bookings` and `movements`
with `status_code`, `description`, `description_cyrillic`, `time_utc`, `time_local`, `location` and `flight`), with
placeholder values. No public waybill is known to show a real reply. `not-found.json` is the service's HTTP 404 reply
for an invented waybill.
