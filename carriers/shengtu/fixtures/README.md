# Fixtures

Replies of SHENGTU's Hualei tracker at `106.55.154.6:8082`.

- `delivered.json`: the track interface's answer for the public sample from ParcelPanel's SHENGTU
  page, re-encoded as UTF-8, with the customer account and signatory fields blanked and the
  shipper's reference and invoice number zeroed: a Shenzhen parcel on the line to the United
  Kingdom, delivered there.
- `no-track.json` and `page-unknown.html`: the interface's no-row answer and the tracking page for
  `ST0000000000NB`, an unused number in SHENGTU's layout.
