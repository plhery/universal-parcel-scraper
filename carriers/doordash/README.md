# DoorDash

DoorDash's DashLink parcels in the United States, which a merchant hands to DoorDash's regional
facilities and a Dasher brings to the door. Tracked through the order page DoorDash's tracking
links open; no account, postcode or browser needed.

## How it works

1. `direct`: one `GET https://www.doordash.com/orders/drive?trackingNumber={number}`. The page is
   built with Next.js, and its server fetches the order's status and streams it into the page as
   React Query state, keyed `["getOrderStatus", number]`. The parser reads that state: the status
   code (`orderDetails.orderStatus`), its wording (`translatedStrings.title`), when the status changed
   and the delivery estimate.
   - The order tracker's props and the query must name the whole number, or the answer is
     indeterminate.
   - An unknown number gets the order tracker with `orderTracker: null` and no query: not found.
     The page's own script then asks DoorDash's status service, which answers 404.
   - A Cloudflare check is a challenge, any other refusal a transport failure. A read that fails
     to reach the site, or hangs, is sent once more (`retry`).

## Notes

- The answer is the current status alone, marked `summary_only`, so a provider's fuller history
  of the parcel stays eligible. The page holds no list of scans; should its timeline field
  (`timelineDetails`) carry steps, they are read as the history.
- The status code stages the answer, whatever the wording, which varies by attempt: a parcel
  back at its facility after a failed attempt keeps the facility's code with a wording that an
  attempt is scheduled. The codes are those the page's script lists.
- The estimate is the window the page gives. A delivered parcel takes its
  actual delivery time, else the time its status changed.
- The merchant is kept as the sender, and the recipient's address and, when the page gives it,
  name are kept, and on the round the Dasher's first name and initial. The Dasher's position and
  the proof of delivery are left out.
- Only DashLink's numbers, DD and fifteen letters and digits, are taken. The page also opens a
  merchant's own Drive delivery ids, which have no fixed shape. Detection offers DoorDash, at low
  confidence, only when the fifteen include a letter: DD and fifteen digits is Colis Privé's.
- The site's JSON gateway (`/unified-gateway/drive/v1/get-order-status`) answers the same status,
  but Cloudflare checks it for clients other than a browser, while the page itself answers plain HTTP.

## Limitations

- No scan history or places; the universal providers relay DoorDash's parcel events.
- The public samples in DoorDash's documentation have expired, so the live test reads a current
  parcel only from `DOORDASH_TRACKING_NUMBER`.

## Testing

`npm run test:carriers:live -- carriers/doordash`. The unknown-number check needs no env vars;
set `DOORDASH_TRACKING_NUMBER` to also read a current parcel.
