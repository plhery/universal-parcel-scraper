# Xingpeng Logistics

Xingpeng Logistics (深圳市兴鹏物流有限公司) is a Shenzhen freight firm running road, air and rail lines across China
and to Hong Kong. Kuaidi100 lists it with szxpwl.com as its site, and that site's tracker answers Kuaidi100's test
number.

## How it works

1. `direct`: one `POST https://www.szxpwl.com/ajax_api.php?action=track` with the form field `the_no`, the request
   the site's tracking page (`track.html`) sends. No session, cookie, account or browser.
2. `retry`: the same request once more when the first fails to reach the service or hangs. The first gets half of
   the budget, so the retry fits in the rest.

The reply is JSON, `{code, message}`. Code 200 carries the rows in `message` as an HTML fragment, one `<br>`-ended
line each: a wall clock, an ideographic space and the wording, newest first. Code 201 with 单号不存在 is the
answer for a number the firm holds no waybill under. Any other refusal is inconclusive, HTML is a browser check or a
changed reply, and a non-200 reply is a moved route.

## Notes

- The reply does not repeat the number; the service is asked for the whole number.
- Rows give a wall clock and no zone; each keeps it as `local_time` and is dated on China's clock with `carrier` as
  the basis.
- An arrival row (货物到达…) names where the goods are, which becomes the row's location. A loading row names the
  next hub, so its place stays in the wording.
- A clause that names a courier, a signer or a phone is dropped from the wording. The courier of the round and who
  signed for a delivered shipment are read into their fields.
- The not-found wording tells the user to ask the firm about numbers from its old system, so a waybill older than
  the current tracker reads as not found.

## Limitations

No weight, piece count or expected delivery. The tracking page shows its answer in a dialog and
takes no number in its address, so there is no tracking link.

## Numbers

The example is six digits. That shape is shared by many firms and says nothing about this one, so there is no
detection rule and no recognition: a lookup asks Xingpeng only when the user picks it.

## Testing

`npm run test:carriers:live -- carriers/szxpwl` reads the public sample, or `SZXPWL_TRACKING_NUMBER`.
