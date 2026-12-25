# Suhu Express

Suhu Express (速虎速运, SUHU Supply Chain) is a Chinese forwarder that flies cross-border
e-commerce parcels to Europe and hands them to a line in the destination country. Its site is
suhusupplychain.com. Tracked through the waybill form on its home page.

## How it works

1. `direct`: `GET https://www.suhusupplychain.com/` for the nonce in the tracking form's inline
   settings (`suhuLogistics`), then `POST /wp-admin/admin-ajax.php` with the action
   `suhu_get_tracking_info`, the number, `language=en` and that nonce, as the form does. It needs
   no cookie, key, CAPTCHA or browser. WordPress gives every visitor the same nonce for at least
   twelve hours, so it is kept for an hour; a kept nonce WordPress refuses is read again from the
   page and posted once more.
2. `retry`: one more read after a network failure, a timeout or a busy answer. The lookup has
   thirty seconds unless the caller gives a budget; the first read gets half of it, but at least
   twenty seconds.

- The reply is JSON with one order per number asked: Suhu's order number, its line's number,
  the destination's country code, and the scans, newest first, each a wall clock, a place, an
  English wording and a four-digit code. The order must name the whole number asked, as its
  order number or its line's.
- An unknown number is `success: false` with "错误信息：未查询到相应订单" (no matching order).
  Only that answer is not found. WordPress answers a nonce it does not accept with HTTP 403 and
  `-1`, which is inconclusive; a redirect or a 404 is a moved route, a browser check is a
  challenge, and any other reply that is not the expected JSON is a schema failure.
- The tracking action answers after eight to thirteen seconds. "Request failed, please try again
  later" means Suhu's own system did not answer the site in time; it is inconclusive with the
  reason `carrier_unavailable`, and asked once more when ten seconds are left. The next try
  often answers.
- The home page is asked gzipped: sent plain, its 240 kB trickle in for longer than a lookup's
  budget.
- The form's results page shows the same reply after a redirect; the adapter does not open it.

## Certificate

www.suhusupplychain.com still sends a certificate that has expired, which Node refuses. The adapter
reads the site through
[trustingExpiredCertificate](../../core/transport/expiredCertificate.ts) with that certificate's
SHA-256 fingerprint: it is trusted past its expiry for this host only, and only while its chain
otherwise reaches one of Node's roots. A renewed certificate verifies as usual. A different expired
certificate fails as a transport error until its fingerprint replaces the one in
[adapter.ts](adapter.ts). The canary cannot read the site, so it lists the carrier without probing
it.

## Notes

- The map stages scans by their code. The first digit is the leg: 1 in China, 2 the export and
  the flight, 3 the destination's last mile.
- Scans are wall clocks on the clock of their place: the China scans read as Beijing time, and a
  flight from China lands in Amsterdam about twelve hours after it leaves only if the `AMS` scans
  are Amsterdam time. Each scan keeps its `local_time` and place.
- J&T Express Germany's notice of the order's data, copied in German, is an hour behind UTC, as in
  [YDH's](../ydh/README.md) and PRD's copies: read so, it falls a minute after Suhu's own sorting
  scan. It gets that instant.
- The reply does not name the line. Its number names it when one carrier's high-confidence
  rule claims it, such as J&T Express Germany's `JTDE` numbers.
- Proof-of-delivery links (`podUrls`) are not kept.
- The site, in mainland China, sometimes drops connections from Europe; such a lookup fails as a
  transport error.
- 17TRACK names the carrier "suhu supply chain".

## Numbers

Parcels the app tracked were numbered TGE, thirteen digits and SH, the first four of them the
year. Universal providers reported each from suhu supply chain and Suhu's tracker answered it,
and no other carrier's parcel has that shape, so `suhu-1` claims it. The tracking action takes
longer than recognition's few seconds, so a low rule could not be confirmed before the providers
named Suhu. Other numbers of three letters, thirteen digits and two letters are not offered. The adapter takes any number of eight or more letters and digits: other numbers
reach it when they are filed under Suhu.

## Testing

`npm run test:carriers:live -- carriers/suhu`, with `SUHU_TRACKING_NUMBER` and optionally
`SUHU_UNKNOWN_NUMBER` set outside the repository.
