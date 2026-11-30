# Fixtures

Replies of SZST's Hualei tracker at `111.230.100.99:8082`.

- `delivered.json`: the track interface's answer for the public sample from ParcelPanel's SZST page,
  re-encoded as UTF-8, with the customer account and signatory fields blanked and the shipper's
  reference zeroed: a Shenzhen parcel on the line to Germany that DHL delivered.
- `no-track.json` and `page-unknown.html`: the interface's no-row answer and the tracking page for
  `SZST0000000000CN`, an unused number in SZST's layout.
