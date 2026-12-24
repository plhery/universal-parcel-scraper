# Kuaiyun Lianmeng

Kuaiyun Lianmeng (快运联盟, kylm360.com) is an alliance of Chinese LTL freight firms whose
member stations hand waybills to one another through shared sorting hubs. Tracked through the service behind
the track page of its site.

## How it works

1. `direct`: one `GET https://omsapi.kylm360.com/track/info?code={number}`, the request the track page sends.
   It needs no cookie, token, account or browser. The reply is JSON, `{success, code, message, data}`, with
   the rows oldest first in `data`, each a time and a sentence.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the
   budget, so the retry fits in the rest.

- `success` with code 200 and no rows is the answer for a number the tracker does not know; the page shows
  未查询到轨迹信息 for it. Any other refusal is inconclusive, HTML is a browser check or a changed route, and a
  non-200 reply is a moved route.
- The reply does not repeat the number; the service is asked for the whole number.

## Notes

- Each row is a sentence that leads with the member's station; it is the description and gives the stage
  through `statuses.json`. A clause that names a person or gives a phone is left out of it; the courier with
  their phone, who signed and the point a parcel waits at become fields of their own.
- The track page also asks `waybill/user` for the member's contact name and mobile to show beside the rows.
  The adapter never asks it.
- The reply states no zone, so every row keeps its wall clock.

## Limitations

- No delivery estimate, weight, service, sender or recipient.
- A waybill the tracker lists without any row reads the same as an unknown number.

## Numbers

The public sample is eleven digits, a shape nothing documents as the alliance's alone, so detection does not
offer Kuaiyun Lianmeng and the adapter answers explicit selection of 6 to 30 letters and digits. The sample
and its source are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/kylm360` tracks Kuaidi100's test number, or the number in
`KYLM360_TRACKING_NUMBER`, and checks an invented number, or the one in `KYLM360_UNKNOWN_NUMBER`, reads as
not found.
