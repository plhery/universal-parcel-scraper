# Quanmin Jiyun

Quanmin Jiyun (全民集運) is a Hong Kong consolidation forwarder with a warehouse in Humen, Dongguan: it collects a
customer's online orders at its warehouse, packs them into one parcel and sends it to Hong Kong, where it delivers
to the door or to pickup points. Tracked through the tracking page on www.hkallup.com.

## How it works

1. `direct`: one `POST https://www.hkallup.com/postdh.php` with the tracking page's form: `keyword`, `prid=2`, the
   tab for outbound numbers, and `act=searchs`. It needs no cookie or account. The reply is HTML: the parcel in a
   list item that names its number and destination, and a table of rows, newest first, each a clock and a text.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

The site runs the same consolidation software as [Zhuanshunda](../zsda56/README.md)'s, in traditional characters,
and the page is read by the reader shared with it (`carriers/zsda56/postdh.ts`).

- The list item, `for_<number>`, must name the number; a parcel of another number is refused.
- The row 查無此單號 under a title naming the number, as `快件跟蹤查詢_<number>_…`, is the answer for a number the
  firm holds nothing under, which is not found. A page with neither, or without the form, is a browser check or a
  changed page, and a non-200 reply is a moved page.
- The form takes the number only in its body, so the catalog gives no tracking link.

## Notes

- No Quanmin Jiyun parcel has been seen. A found page is read in the layout the software gives on Haixin Express's
  site, and the firm's own texts have not been seen, so the status map holds none: the shared wording rules stage
  the rows they read, and the rest keep no stage.
- Clocks have no zone. The firm works from its Dongguan warehouse and its rows name no place, so every row is dated
  on China's clock, with `carrier` as the basis.

## Limitations

- The tracking page sends every visitor to the site's sign-in page, and its form's lookup is redirected there too,
  so a lookup fails as an unavailable service. Tracking a parcel there needs the customer's own account.
- No location, delivery estimate, weight, sender or recipient, and no pickup point.
- The form's tab for inbound numbers, `prid=1`, is not asked.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 6 to 30 letters and digits with a digit.

## Testing

Set `QUANMIN_JIYUN_TRACKING_NUMBER` (and `QUANMIN_JIYUN_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/quanmin-jiyun`.
