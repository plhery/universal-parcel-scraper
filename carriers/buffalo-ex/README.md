# BUFFALO

BUFFALO International Logistics ships parcels from China to South Africa, clears them through
South African customs and delivers them from its own depots or hands them to a local courier.
Tracked through its tracker at `www.buffaloex.com/tracks.html`, with the last four digits of the
recipient's phone that the tracker asks for.

## How it works

1. `trawl`: the browser service opens the tracker and fills its form with the number and the
   digits, BUFFALO's [own helper](../../trawl/buffalo-ex-browser.mjs) in the service. The page asks
   `track-captcha-status.html` whether it wants a five-character image code and a Cloudflare
   Turnstile check. A local OCR process reads the code, in lower case, which the form accepts;
   an unreadable image is refreshed. When the page asks for Turnstile, the page's own widget
   runs. The helper posts the form at most four times, for refused codes, and returns the
   replies to the posts of this number with these digits, without the values posted back.

- The digits come from the optional `phoneDigits` input. Without them the tracker shows
  nothing, so the adapter asks for them before any request and other sources are asked.
- The digits travel to the service in the page address's fragment, which no request carries.
  The helper opens the tracker without them and types them into the form's field.
- The tracker answers an unknown number and wrong digits with the same notice, "Sorry, no trace
  information was found for this waybill", which is `input_required` with the reason
  `phone_digits_mismatch`.
- A refused code or Turnstile check after the helper's tries is a challenge; the firewall's
  page or HTTP 418 a challenge.
- The reply lists one item per order, headed `Order No:` and `Custom No:`. The order asked must
  be among them; a custom number asked answers with the order number as the canonical number.
- The adapter takes no route that skips the phone check. The older JSON records the page's code
  still names, on `customer.buffaloex.co.za` and `index.buffaloex.com`, stay unused.

## Notes

- Each row states its clock with the offset of the system that wrote it, `GMT+8` in China and
  `GMT+2` in South Africa, and keeps it. The list stays in the page's order, newest first.
- A row's location is the depot it names in square brackets. The customs reference and the
  proof-of-delivery images are not read.
- `statuses.json` records BUFFALO's sentences and the local courier's scans the tracker and the
  providers show after the hand-over; the map reads them for every source.

## Limitations

- The reply's list comes from the former tracker's archived replies and the current page's
  styles, until a lookup with a reader's digits confirms it.
- No ETA, weight or recipient details.

## Numbers

BUFFALO's tracker calls its number the order number. Archived lookups on its tracker show
BUFZA, ten digits and YQ; universal providers name BUFFALO for BUFZA, a digit, two letters, five
digits, two letters and YQ, with letter codes that vary (SK and BU, CL and another pair), and answer
with BUFFALO's order confirmation when the last of those two is a digit. The high-confidence rule
claims both layouts, the second with a letter or a digit last: the BUFZA prefix and YQ suffix are
BUFFALO's own. The former tracker used fifteen-digit order numbers; no rule claims them, since many
carriers print bare digit runs of that length. The tracker also takes the sender's number, which it
calls the custom number.

Domestic South African orders start `BUFEX-` and belong to BUFFALO's South African site, whose
[tracker](https://www.buffaloex.co.za/track.html) answers HTTP 418 with Huawei Cloud's
access-block page.

Yanwen hands some of its parcels for South Africa to BUFFALO's warehouse in Guangzhou. Yanwen's
tracker finds such a parcel by BUFFALO's number, binds it on the page and shows Yanwen's pickup,
BUFFALO's rows and the South African courier's rounds under Yanwen's own number. It does not
know the parcels BUFFALO takes from other senders.

## Statuses

Providers relay the local courier's round as "SCAN VEHICLE DEPARTURE" early in the morning, and the
parcel back at the depot undelivered that evening as a bare "RETURNS"; it leaves again on the next
round, and after rounds like these goes back to the sender. The courier collecting the parcel from
BUFFALO's depot, after the customs release and the hubs, is "COLLECTED". A courier's trip after the
parcel is "Scanned into cage" and before the delivery is "In trip". The map reads the departure and
the trip as out for delivery and the return as a failed attempt; a rule scoped to BUFFALO reads the
collection as in transit. Elsewhere a vehicle can leave for another depot, a trip can run between
depots, the word can name a return to the sender, and a collection is the acceptance.

"International Shipping" is the parcel gone from China and "Dispatching" the parcel at the depot
before a driver takes it: both in transit. "Driver Pick the Order" is out for delivery.

A depot taking the parcel back from the courier, "Returned to BUFFALO warehouse[…]" with the depot's code, is
an exception: no round goes on.

Yanwen relays the local courier collecting a parcel from BUFFALO's depot as "The parcel has been picked up from
Buffalo", with the courier and depot after "Site:". It comes after the depot's receipt, so it is in transit, not
the acceptance from the sender that a bare pickup is elsewhere.

## Links

`buffaloex.com/tracks.html?order={number}` is the address the site's home page form submits to;
the tracker opens with an empty form. Archived lookups used the former `track.html` page and the
`express/record` page with the same `order` parameter.

## Testing

```sh
FLARESOLVERR_URL=… npx vitest run carriers/buffalo-ex/adapter.live.test.ts
```

The control asks a public sample with made-up digits. `BUFFALO_EX_TRACKING_NUMBER` and
`BUFFALO_EX_PHONE_DIGITS` look up a parcel with its recipient's digits.
