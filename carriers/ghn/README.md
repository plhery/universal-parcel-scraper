# GHN

Giao Hàng Nhanh (GHN) parcels are read from the tracker on [donhang.ghn.vn](https://donhang.ghn.vn/),
with the last four digits of the recipient's or sender's phone. The browser service gets the
page's Turnstile pass, and the adapter makes the page's lookup with it.

## Numbers

GHN order codes, which GHN's API calls its tracking code, are eight letters and digits;
lookups archived from GHN's tracker show them starting `G`, and a few older ones nine or ten
characters. Eight-character codes are also GLS's layout, so no rule claims them.

## Links

GHN's site opens its tracker as `donhang.ghn.vn/?order_code={number}`, and the library reads
the number from that address.

## Retrieval

The tracker's lookup, `POST fe-online-gateway.ghn.vn/order-tracking/public-api/client/tracking-logs`,
takes `order_code` and `phone_verify`, the SHA-256 hash of the code, a `|` and the digits as typed,
and a `captcha-pass` header. The page gets that pass from `captcha/verify` in exchange for its
Cloudflare Turnstile token, for one order code; it lasts ten minutes and serves more than one
lookup.

The browser service's [helper](../../trawl/ghn-browser.mjs) opens the tracker for the code, waits
out Cloudflare's check of the page, lets the widget give its token and submits the form with a
placeholder phone. It lets through only the verification of that whole code, aborts the page's
lookups and every other request to GHN's gateways, and hands back the pass, its lifetime and the
browser's User-Agent. The phone digits and their hash never reach the browser service. The adapter
then sends the lookup itself, with the pass and the same User-Agent.

The reply's `order_info` carries the order's status and GHN's delivery estimate, and
`tracking_logs` its scans: a status code, its label, a clock, the post office's address and, for
a failed step, a reason, which is kept when it holds no phone number. `to_address` is the
recipient's address, which GHN gives for the digits. The staff member who scanned a step, the
sender's address, the cash on delivery and the delivery photos are not read. A scan's clock with
an offset stays an instant; one without is read in Vietnam. Status codes come from the page's
script, which labels most of them; `finish` and `waiting_to_finish` close the order and move
nothing. After a return starts, the later scans take the parcel back to the sender,
whose receipt ends it.

## Limitations

GHN answers `PHONE_VERIFY_FAIL` for wrong digits and for a code it does not know alike, so the
adapter cannot report a parcel as not found: it asks for the digits again. Without digits the
adapter makes no request and other sources are asked. A pass comes only from the page's widget,
so every lookup opens the page in the browser service, and the adapter does not recognize numbers.

The gateway allows the verification ten requests and the lookup two in a short window, and names
the window's end in `x-ratelimit-reset`.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/ghn/adapter.live.test.ts
```

The live test asks for a public sample in `numbers.json` with made-up digits, which GHN refuses.
`GHN_TRACKING_NUMBER` and `GHN_PHONE_DIGITS` track a parcel with its digits.
