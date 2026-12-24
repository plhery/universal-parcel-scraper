# PDS Direct

PDS Direct deliveries are tracked on its own tracker.

PDS Direct, of Oldbury in the West Midlands, delivers fragile and large items with two-person
crews across the UK and Ireland, and runs warehousing.

## Numbers

Its tracker takes a reference; its tracking links carry a GUID. No public page shows one, so there is
no rule. The adapter takes 4 to 64 letters, digits and hyphens, and gives a GUID stored without its
hyphens, as a consumer that drops them keeps it, its hyphens back for the lookup and the link.

## How it works

The tracking page, a Vue app, asks `webportal.pdsdirect.co.uk/PDS/Order/GetTrackTraceInfo/?reference=`
for the reference, without a login or CAPTCHA. The page sends the anti-forgery token every visitor gets;
the lookup answers without it, so the adapter sends one GET. It reads the delivery's status name, the
scans' times and wording, and the delivery day. A lookup that fails to reach the tracker or hangs gets
one more try.

- `null` is not found: the tracker holds no order under the reference, or none in the 30 days the
  page's settings name. The two read the same, so an older delivery reads as not found. The page words
  it "The reference was not found".
- An order without scans has no history yet.
- Cloudflare's browser check is a challenge. HTTP 429 is a rate limit, and another HTTP answer, such as
  a redirect to the portal's login, an unavailable tracker.

## Notes

- Scans carry wording, not codes, staged by the shared wording rules. The delivery's stage comes from
  its status name when the rules read it, else from the newest staged scan.
- The page reads a scan's time without an offset in the browser's zone, so it is kept as a wall clock.
- The expected delivery is the planned day with its ETA window, or else the timeslot's hours, when the
  page shows the ETA, and the due day otherwise. A collection, or a delivered order, has none.
- The page does not read the reference back from the reply, so the adapter cannot bind the reply to it.
- The recipient, their address, the driver and who signed are read from the delivery stop. The
  collection's address and driver, the contacts, the photo, the signature and the weight, which has
  no unit, are not kept.
- The public references in `numbers.json` are past the window, so the found reply is synthetic, in the
  layout the tracking page's script reads.

## Links

`webportal.pdsdirect.co.uk/tracktrace?reference=<reference>` opens one delivery, and the
library reads the reference from `reference`.

## Testing

Set `PDS_DIRECT_TRACKING_NUMBER` outside the repository for a delivery from the last 30 days and run
`npm run test:carriers:live -- carriers/pds-direct`. The not-found check asks an invented reference, or
`PDS_DIRECT_UNKNOWN_NUMBER` when set.
