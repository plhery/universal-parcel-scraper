Replies of ICC Courier's `GET https://icccourier.gr/api/voucher/search?voucher=<number>`.

- `not-found.json`: the HTTP 404 reply for an invented number, as the tracker gave it.
- `found.json`: synthetic. No public ICC Courier number has been seen, so it is shaped from the tracking page's script
  (`icccourier.gr/_nuxt/*.js`, the `voucher/search` page), which reads `rows`, `summary`, `parcelCount`, `provider`,
  `representativeId` and `orderGroups`, and splits a row's `datetime` at its space into day and time. The description
  ids 27 and 5 are among those the script names; the wordings, places, the day-first date and the times are invented.
