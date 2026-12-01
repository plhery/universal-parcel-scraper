# Haixin Express

Haixin Express (海鑫运通, 深圳市海鑫运通国际货运代理有限公司) is a consolidation forwarder in Shenzhen: it collects a
customer's online orders at its warehouse, packs them into one parcel and sends it abroad, with a warehouse in South
Africa among its lines. Tracked through the tracking page on hxyt56.cn.

## How it works

1. `direct`: one `POST http://www.hxyt56.cn/postdh.php` with the tracking page's form: `keyword`, `prid=2`, the tab
   for parcels sent abroad, and `act=searchs`. It needs no cookie or account. The reply is HTML: the parcel in a
   list item that names its number and destination, and a table of rows, newest first, each a clock and a text.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

The site runs the same consolidation software as [Zhuanshunda](../zsda56/README.md)'s, in the same template, and the
page is read by the reader shared with it (`carriers/zsda56/postdh.ts`). The site answers over plain HTTP only.

- The list item, `for_<number>`, must name the number; a parcel of another number is refused.
- The row 查无此单号 under a title naming the number, as `快件跟踪查询_<number>_…`, is the answer for a number the
  firm holds nothing under, which is not found. A page with neither, or without the form, is a browser check or a
  changed page, and a non-200 reply is a moved page.
- The form takes the number only in its body, so the catalog gives no tracking link.

## Notes

- No Haixin Express parcel has been seen. A found page is read in the layout the software gives on Zhuanshunda's site,
  and the firm's own texts have not been seen, so the status map holds none: the shared wording rules stage the
  rows they read, and the rest keep no stage.
- Clocks have no zone and come to the second or to the minute. The firm works from Shenzhen and its rows name no
  place, so every row is dated on China's clock, with `carrier` as the basis.

## Limitations

- No location, delivery estimate, weight, sender or recipient, and no delivery carrier at the destination.
- The form's tab for domestic numbers, `prid=1`, is not asked.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 6 to 30 letters and digits with a digit.

## Testing

Set `HAIXIN_EXPRESS_TRACKING_NUMBER` (and `HAIXIN_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/haixin-express`.
