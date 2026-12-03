`waybill.json` and `updates.json` are synthetic: an invented air waybill in the layouts ENXT's track-and-trace frame
reads from `GET /api/TrackAndTrace/501-<serial>` (`prefix`, `serial`, `routes`, `airports`, `carriers`) and
`GET /api/Messages/GetFSUData` (`Origin_IATA`, `Destination_IATA`, `Flight_Date`, `FSU_Code`, `FSU_Description`), with
placeholder values. No public waybill is known to show a real reply. `not-found.json` is ENXT's HTTP 404 reply for an
invented waybill.
