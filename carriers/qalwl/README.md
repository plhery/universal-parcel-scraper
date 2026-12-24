# Qi'anli Logistics

Qi'anli Logistics (启安力物流, 苏州启安力物流有限公司) is a road freight firm in Suzhou, Jiangsu,
carrying part loads between its branches. Its site's 货物查询 page looks waybills up by number.

## How it works

1. `direct`: `GET https://www.qalwl.com/info-7-c.html?order_num=<number>`. The page asks no cookie,
   session or account, and looks up only the whole number.
2. `retry`: one more try when the request fails to reach the site or hangs.

- A list (`ul_re`) gives the history newest first. Each row has a bold label, such as 已发车, a
  clock and a sentence. The adapter keeps the label as the row's code and the sentence as its
  description.
- The page does not repeat the number, so the answer cannot be checked against it.
- For a number it holds nothing under, the page stops right after its form, with no notice. That is
  read as inconclusive (`portal_not_found`) rather than not found, and so is a list without a row.
  A page without the form is a changed page, and a bot check a challenge.

## Notes

- Rows are dated on China's clock with `carrier` as the basis, each keeping its wall clock.
- 【启安力3部】 at the start of most rows is the firm's department, not a place. A row's location is
  the branch it names, as in 快递已到达郑州市网点 or 快递已从苏州市网点发出.
- The wording leaves out empty or digit-only brackets, a signer after 签收人, truck plates, and
  anything after a phone number. A delivered waybill's signer is read into its own field.
- The labels and their stages are in [`statuses.json`](statuses.json). The outside transfer
  (外部中转) and the receipt upload (回单) keep the stage before them.

## Limitations

- No origin, destination, weight or expected delivery.

## Numbers

The sample is QAL and twelve digits. One sample does not establish the format, so there is no
detection rule: a lookup asks Qi'anli only when the user picks it. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`QALWL_TRACKING_NUMBER=… QALWL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/qalwl`
