# Pos Indonesia

Tracks Pos Indonesia waybills and postal items, sent within Indonesia, abroad or to Indonesia from abroad,
through its tracking page.

## How it works

1. `trawl`: the browser service opens the English tracking page, `posindonesia.co.id/en/tracking/<number>`.
   The page runs its own Cloudflare Turnstile and, once the widget gives it a token, posts the number with
   the token to a server action at its own address. The service's [helper](../../trawl/pos-indonesia-browser.mjs)
   clicks the widget's checkbox when Turnstile asks and captures that one post for the whole number.

- The action answers nothing for a number the page does not find, which is not found, `CAPTCHA_INVALID`
  for a refused token, which is a challenge, or the item: its number, product, shipment date and scans. The
  item's number must be the whole requested number.
- TRAWL's own Turnstile solver is left out: the action answers nothing to a token it injects.
- The app service the Android app uses, `jembatan.posindonesia.co.id`, refuses requests from outside the app
  before reading its key, from servers and homes alike.

## Numbers

Pos Indonesia prints three layouts. Waybills are `P`, a six-digit posting date and seven digits, which
`pos-indonesia-1` suggests. Older domestic barcodes are eleven digits, which other carriers print too and no
rule claims. International items carry UPU S10 numbers, and the page also tracks items from abroad once
Pos Indonesia handles them. Postal detection keeps S10 numbers with the generic postal carrier; one ending
`ID` only suggests Pos Indonesia. An S10 item from abroad bound for Indonesia is handed to Pos Indonesia under
the sending post's number. The adapter takes all three, an S10 number only with a valid check digit, and
treats anything else as invalid without a request.

Recognition asks Pos Indonesia about waybills and its own S10 numbers in the browser phase only, since the
page needs a browser for its check.

## Notes

- Newer scans lead with an English status, such as `On Shipping | Paket tiba di Hub …`; the status is the
  scan's code and gives its stage. The page repeats `Accepted at Post Office` at each branch that receives the
  item, so it reads as in transit.
- Older scans are an Indonesian sentence alone, which names its step: the waybill made at the counter, a
  process at an office, the postman's run sheet or the delivery. The step gives the stage.
- The wording is kept as the page writes it, with the staff member who scanned the item and, after a
  delivery, who took it; who took it is read from the newest delivered scan. The postman of the newest round is
  `courier_name`, and a clerk or a staff number is not read. Locations are the last office a sentence names and its postcode, without the letters of its office code.
- Indonesia keeps three time zones and the page names none, so scan clocks stay local times.
- The reply also gives the product, which is the service name, and the recipient's name and address as the site
  masks them. The helper drops the sender's name and address.

## Limitations

- No delivery estimate, pickup point, weight or destination country.
- The page does not find older items: several samples in `numbers.json`, the eleven-digit barcodes among them,
  answer nothing.

## Links

The tracking form opens `posindonesia.co.id/id/tracking/{number}`, or `/en/` for the English page, and the
library reads the number from either. Older pages passed it as `resi` on the tracking page, which the library
also reads.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/pos-indonesia/adapter.live.test.ts
```

The live test tracks a public sample in `numbers.json` through the browser service at `FLARESOLVERR_URL`;
`POS_INDONESIA_TRACKING_NUMBER` tracks another item.
