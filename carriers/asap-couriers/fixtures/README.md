Replies of ASAP Couriers' tracker.

- `not-found.html`: the `<main>` of `GET https://asapcouriers.gr/tracking?number=<number>` for an invented number, as
  the tracker gave it.
- `events-unavailable.json`: `GET /api/public/tracking-events.php?serial=<serial>` for an invented serial, as the
  tracker gave it.
- `found.html` and `events.json`: synthetic. No public ASAP Couriers number has been seen, so they are shaped from the
  tracking page's script (`asapcouriers.gr/assets/cache/tracking.*.js`), which reads the card's `data-serial` and the
  events' `reason_code`, `description`, `event_datetime`, `delivered_to`, `delivery_address`, `pay_on_delivery` and
  `driver_name`, newest first. The codes are among those the script names; the rest is invented.
