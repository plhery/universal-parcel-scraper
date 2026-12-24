# Poșta Panduri

Poșta Panduri parcels are tracked on LivrariOnline's tracker.

Poșta Panduri, run by C Solution S.R.L. in Bucharest, delivers parcels in Romania through its
Pachetomat lockers and couriers, and for online shops through its LivrariOnline platform. Its site is
postapanduri.ro.

## Numbers

One archived Poșta Panduri AWB is known, too few for a rule. The adapter takes 4 to 30 letters and digits.

## How it works

The adapter opens the AWB's page on `static.livrarionline.ro/Tracking/` with the AWB as `awb`, as the
tracking forms of postapanduri.ro and pachetomat.ro do, without a session or CAPTCHA. The server renders
the page: the AWB, its service, weight and courier, then a Stare table with the current status and an
Istoric table with the scans before it, each with its town, wording and date. A lookup that fails to reach
the tracker or hangs gets one more try.

- "AWB-ul … nu se regaseste in sistem." with the AWB asked is not found.
- A page without scans has no history yet.
- A page for another AWB is inconclusive. HTTP 429 is a rate limit, a Cloudflare check a challenge, and
  another HTTP answer an unavailable tracker.

## Notes

- Scans carry Romanian wording, not codes. Each is staged by its words, and the parcel's stage is the
  newest staged scan's. The current status can repeat the newest history row; it is kept once.
- Dates are Romanian long dates with a time on the tracker's clock, kept as wall clocks.
- LivrariOnline also books other couriers, such as Cargus, and the page names the courier. When it names
  another carrier the catalog tracks, the adapter gives it as the delivery carrier.
- The destination is the recipient's address, or a locker, which is the pickup point while the parcel
  waits there. The locker's directions and the courier company's phone are not kept.
- The tracker forgets parcels after some months, so the archived number no longer answers. The found
  fixture is its archived page.

## Links

The tracking page opens numbers from its `awb` parameter.

## Testing

Set `POSTA_PANDURI_TRACKING_NUMBER` outside the repository for a found AWB and run
`npm run test:carriers:live -- carriers/posta-panduri`. The not-found check asks an invented AWB, or
`POSTA_PANDURI_UNKNOWN_NUMBER` when set.
