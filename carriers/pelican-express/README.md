# Taiwan Pelican Express

Taiwan Pelican Express is the Taiwanese door-to-door parcel network 台灣宅配通.
Its [public search](https://query2.e-can.com.tw/%E5%A4%9A%E7%AD%86%E6%9F%A5%E4%BB%B6A.htm)
asks for the first twelve digits of the waybill. A checksum shared by other national
networks does not establish Pelican ownership, so no rule claims the number.

## How it works

1. `direct`: one GET of the guest detail page,
   `https://query2.e-can.com.tw/self_link/id_link.asp?txtMainID={number}`, with the waybill's
   first twelve digits, as the public search opens it, with no key, cookie or CAPTCHA. The page
   is in Big5.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The page lists a row per scan of each piece: the piece (the waybill and a three-digit piece
number), the cargo status, its explanation, the date and time, and the branch. A row for another
waybill is inconclusive. A page whose table has its header alone is not found.

## Notes

- Pelican keeps two months of history, so a waybill older than that reads as not found, like one
  never issued.
- The statuses are Pelican's own wordings, staged by [statuses.json](statuses.json); the
  explanation, such as who signed or why a scan was late, follows the status in the description.
- The page states no zone; Taiwan keeps one offset all year, but a scan keeps its wall clock in
  `local_time`.
- The page also names the sender and the recipient, masked, which are kept as it masks them, and
  the shipper's order number, which is not read. The only signer an archived page shows is `本人`,
  the recipient in person, which is no name.
- The multi-number form and the former `id_link_c.asp` route are other ways in; the adapter does
  not use them.

## Testing

Set `PELICAN_EXPRESS_TRACKING_NUMBER` (and `PELICAN_EXPRESS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/pelican-express`.
