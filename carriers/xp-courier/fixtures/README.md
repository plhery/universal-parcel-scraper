Replies of XP Courier's `GET https://www.xpcourier.gr/api/track?identifier=<number>`.

- `not-found.json`: the HTTP 404 reply for an invented number, as the tracker gave it.
- `found.json`: synthetic. No public XP Courier number has been seen, so it is shaped from the tracking page's script
  (`xpcourier.gr/assets/index-*.js`), which reads `events[].Status` and `events[].ExecutedOn`, the current status
  first. The codes are among those the script names; the times are invented.
