# Parceljet fixtures

Replies of `admin.parceljet.com/psj-cloud-web/api/method=com.psj.biz.track.get`, the service the tracking page at
[parceljet.com/track](https://www.parceljet.com/track) posts numbers to.

- `found.json`: synthetic, in the layout the page's tracking view
  ([index-Dx6Xh6SG.js](https://www.parceljet.com/assets/index-Dx6Xh6SG.js)) reads: `data` with the number, its latest
  place, time and wording, and its rows, each a time and a wording. No public number is known, so the number, place,
  wordings and times are made up.
- `not-found.json`: the tracker's reply for `PJ00000000017`, an invented number, its trace id zeroed.
