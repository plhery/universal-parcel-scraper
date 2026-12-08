# Depo

Depo is Mediaprint-Kapa Pressegrosso's network of pickup points for e-shop parcels in Slovakia,
with home delivery by its own couriers. Tracked through the tracker on its website.

## How it works

1. `trawl`: the browser service opens the tracker page for the number,
   `depo.sk/sledovanie-zasielky/?number=<number>`. The page gets its own reCAPTCHA v3 token and
   posts it with the number to `POST /engine/wp-admin/admin-ajax.php`, action
   `get_tracking_info`. The service's [helper](../../trawl/depo-browser.mjs) captures that post
   alone and passes on each state's name, time and place, without the sender or the cash on
   delivery.

- The reply is HTML in a JSON envelope and does not name the number, so the helper binds it to
  the post that asked for the whole number.
- The tracker checks the token: without one, or with one reCAPTCHA scores too low, it answers
  `recaptcha-failed`. From a server, it refuses the token the page asks for as it loads. The
  helper then waits four seconds and submits the prefilled form once, which asks for a new token;
  a second refusal is a challenge. The site's firewall answers a request it refuses with HTTP 466 and an
  `Access Forbidden` page, also a challenge.
- A number the tracker does not know gets an error that names it and says `sme nenašli`, which is
  not found. Another error is inconclusive.

## Notes

- States are staged by their name. Names the map does not know go through the shared wording
  rules.
- State times are Slovak wall clocks to the minute. Depo works in Slovakia alone, so the adapter
  reads them in `Europe/Bratislava`.

## Limitations

- No sender, cash on delivery or proof of delivery.

## Numbers

The tracker takes digits only, and so does the adapter. The samples and their sources are in
[`numbers.json`](numbers.json); a label number is thirteen digits, a length many carriers share,
so no detection rule names Depo.

## Links

`depo.sk/sledovanie-zasielky/?number=<number>` opens one parcel, and the library reads the
number from that address.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/depo/adapter.live.test.ts
```

The live test tracks a public sample in `numbers.json` through the browser service at
`FLARESOLVERR_URL`; `DEPO_TRACKING_NUMBER` tracks another number, and `DEPO_UNKNOWN_NUMBER`
checks the not-found answer.
