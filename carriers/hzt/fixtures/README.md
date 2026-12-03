# Fixtures

- `not-found.json` is the live reply of `GET hztgjwl.com/api/selectTrack?documentCode=<number>`, the request the
  waybill query at [hztgjwl.com/query](https://hztgjwl.com/query/) makes, for an invented number. The relay answers
  in GBK; the file is UTF-8.

A found record is read with the Hualei platform's shared synthetic fixtures in
[carriers/gzyl/fixtures](../../gzyl/fixtures/README.md): the page's script draws the same fields
(`trackingNumber`, `consigneeCountry`, `trackDate`, `trackContent` and `trackDetails[]` of `track_createdate`,
`track_location` and `track_content`).
