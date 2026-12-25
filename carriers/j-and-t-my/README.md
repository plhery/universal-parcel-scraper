# J&T Express Malaysia

Tracks J&T Express Malaysia waybills on the tracker of [jtexpress.my](https://www.jtexpress.my/tracking), through
the browser service, which solves the puzzle the page asks for. J&T Express Malaysia is J&T's parcel network in
Malaysia; [J&T Cargo Malaysia](../j-and-t-cargo-my/README.md) is another one, with a site of its own.

## Numbers

J&T Malaysia's tracker answers waybills of twelve digits and of fifteen. The public samples read back from it have
twelve digits from 63, and the ones of fifteen start with 680. Many carriers print twelve or fifteen digits, so both
rules suggest J&T Malaysia at low confidence. Recognition through the browser asks it about the fifteen digits from 680,
once the carriers it can ask without a browser have missed them. Twelve digits belong to too many carriers for a page
that has to be opened each time.

## How it works

1. `trawl`: `jtexpress.my/tracking/{waybill}` writes the waybill into its form and submits it. The site asks for a
   Tencent puzzle first, a piece to drag into its gap, and takes the lookup, a POST to `/track`, only with the ticket
   of a solved one. The browser service's [helper](../../trawl/j-and-t-my-browser.mjs) opens that page, drags the
   piece, lets through only the page's lookup of the whole waybill and hands back its reply. A helper that could
   place no gap in the pictures it was shown is asked once more, in a new browser context.

## Notes

- The reply is a piece of the page: a card with the waybill, and its scans under their days, newest first. Each has a
  label ("Delivery Scan"), its site and a sentence. The label decides the stage, since its sentence can change; the
  sentence is the event's text, its site out of J&T's brackets.
- A round names its courier, which is `courier_name`. Their phone comes masked down to its last digits, so it is left
  out.
- Gateways write the same scan several times in a minute. One is kept.
- The clocks have no zone. Malaysia keeps one time, so the parser dates every scan on Kuala Lumpur's, whatever town its
  site seems to name: "PEN GATEWAY" is Penang's, and a town in India is called Pen. `places/hubs.json` places that
  gateway and "SHAHALAM GATEWAY" in Malaysia.
- A hold's sentence gives its reason, often in Malay ("Bungkusan Salah Diagih": sent to the wrong drop point). The reason
  decides the stage, so the map takes each by itself.
- A refused ticket answers HTTP 422, which is a challenge and says nothing about the waybill.
- The sender and the recipient are always masked.

## Limitations

- Every lookup opens the page in the browser service, so the adapter has no recognition over plain HTTP.
- The picture of the delivery is shown only for digits of the recipient's phone, so it is not read.
- J&T Malaysia's app has the same tracking behind the same kind of puzzle, and signs its requests with a secret in its
  packed code. The router J&T Indonesia's app uses exists for Malaysia too and answers code `490`, asking for a newer app.

## Testing

```sh
FLARESOLVERR_URL=http://127.0.0.1:8191 npx vitest run --config vitest.carriers-live.config.ts carriers/j-and-t-my/adapter.live.test.ts
```

The live test tracks a public sample in `numbers.json` through the browser service at `FLARESOLVERR_URL`;
`J_AND_T_MY_TRACKING_NUMBER` tracks another shipment.
