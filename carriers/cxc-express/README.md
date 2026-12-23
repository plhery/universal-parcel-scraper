# CXC Express

Tracks waybills of CXC Express (CXC快遞中心有限公司), a Hong Kong courier founded in 2000 that delivers documents,
business parcels and online orders across Hong Kong and ships China–Hong Kong and international express. Its site is
cxc.com.hk; cxc.hk, its older address, redirects there.

## How it works

1. `direct`: `GET https://cxc.com.hk/api/captcha/generate` answers a picture code and its id; the shared text model
   (`core/transport/text-captcha-worker.mjs`, profile `cxc-express`) reads its four characters, and
   `POST https://cxc.com.hk/api/track/order_track` sends the number with the code and its id, as the tracking page does.
   The reply is a stream: one `event: track` message for the number, then `event: done`. A refused or unread code takes
   a new picture, up to four. The tracker refuses a right code sent back within about half a second of its picture, so
   the adapter sends it a second after.

No account, cookie or browser is needed.

## Notes

- The answer read is the one whose `orderCode` is the number asked. Its code 5 ("运单不存在，非法运单") is the tracker's
  answer for a number it holds no waybill under, read as not found; code 4 (a waybill not yet ordered) and code 6 (a
  reference naming several waybills) are inconclusive.
- The page reads a waybill's rows from `data.tracks`, `data.forwardTracks` or `data.returnTracks`, or from
  `info.info_plus` in an older layout, and the adapter reads them the same way. Rows carry the wall clock of Hong Kong,
  which has one offset, so they are dated with the carrier's zone as the basis.
- Rows carry a step code the page labels; the 回件 steps (6, 7, 10) name either a returned item or the return slip a
  courier brings back after a delivery, so they keep the stage of the row before them. The proof-of-delivery photos
  attached to a signed row are discarded.

## Limitations

- No CXC waybill has been seen found under a public number: the found reply is read in the layout the tracking page's
  script reads. The live check covers the route and its not-found answer.

## Numbers

No public page shows one of its numbers, so there is no rule and detection never offers the carrier. The adapter takes
6 to 40 letters, digits and hyphens.

## Links

`cxc.com.hk/track?code=<number>` (or the same path on cxc.hk) opens the tracking page with the number filled in; the page still asks for the picture
code.

## Testing

Set `CXC_EXPRESS_TRACKING_NUMBER` outside the repository (and `CXC_EXPRESS_UNKNOWN_NUMBER` to replace the invented
number) and run `npm run test:carriers:live -- carriers/cxc-express`.
