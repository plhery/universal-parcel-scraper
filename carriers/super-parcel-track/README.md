# Super Parcel Track

Super Parcel Track is a Chinese parcel line shipping web shop orders from China to Europe, duties unpaid.
Its tracker is track-sp.com; Ant Parcel, at ant-parcel.com, is the same line under another name
and reads the same tracker.

## How it works

The tracker's detail page, `GET /tracking/detail?tracking_num=<number>`, embeds the query it signs for the
number: the number, the visitor's address and the page's hash. The page posts that query back, and the
adapter does the same, over HTTPS:

1. `direct`: the detail page, then `POST /tracking/detail/from_us_site_need_config.html` with the query,
   which answers the order's config, then `POST /tracking/detail/ajaxTracking.html` with that config,
   which answers the rows. No account, session, CAPTCHA or browser is needed.
2. `retry`: the same three requests once more after one fails to reach the tracker or hangs.

The config lookup answers a number the tracker does not hold with `Not Found`, a missing parcel. A query
the page did not sign gets another refusal, which stays inconclusive.

## Notes

- Rows carry a Unix time and English words, without a place. They come newest first but for an
  occasional slip, so they are put back in order.
- The rows are staged by the shared wording rules; a row they do not read has no stage. DPD's data
  record of the sender's goods issue ("Sender goods issue"), which comes while the parcel is still in
  China, is a notice: the parcel keeps the stage of the scan before it.
- The reply names the delivery carrier and its number. DPD Germany (`DEDPD`) is read as a hand-over;
  a delivery carrier the adapter does not know yet is left out.
- The rows listed above the hand-over row ("Delivered to local carrier") are the delivery carrier's
  scans, relayed with that carrier's wall clock but stamped as if it were Shanghai's: DPD Germany's
  scans come seven hours early in winter. With DPD Germany named, they are read again on Berlin
  time, and so is its data record among the line's first rows, so they match DPD's own scans.
- The weekly canary probes the detail page.

## Limitations

- The fixtures are synthetic, in the layout of the tracker's replies: no public page shows a found
  Super Parcel Track parcel.
- The origin is not read: the reply gives the country the line flies from, not the sender's.

## Numbers

Detection claims `SP` and sixteen digits, the shape of parcels its tracker holds. No public page shows
a Super Parcel Track number, so the sample is made up.

## Links

The tracker opens numbers from its `tracking_num` parameter. Ant Parcel's page takes the number from
the same parameter or from its path.

## Testing

Set `SUPER_PARCEL_TRACK_TRACKING_NUMBER` (and optionally `SUPER_PARCEL_TRACK_UNKNOWN_NUMBER`) outside
the repository and run `npm run test:carriers:live -- carriers/super-parcel-track`.
