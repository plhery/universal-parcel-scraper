# DPD Greece

Tracks DPD Greece waybills through MyDPD's public tracker at mydpd.dpd.gr, read by the browser
service.

DPD Greece is the DPD network's national carrier in Greece. It belongs to the Speedy group, as DPD
Romania does, and runs the same MyDPD tracker on its own host. Parcels it hands to the DPD network
abroad also carry a fourteen-digit DPD group parcel number, which the `dpd` entry covers.

## How it works

1. `trawl`: the browser service opens `https://mydpd.dpd.gr/pub/tracking/<waybill>?language=en`.
   The page passes its Cloudflare Turnstile check and asks
   `https://mydpd.dpd.gr/rest/public/track?id=<waybill>&language=en&mobile=N` with its token, and the
   service's capture helper keeps that one reply for the whole waybill. The token stays in the
   browser. A page that sends no request did not pass its check. Passing it takes the page seconds:
   a lookup that cannot leave the service ten seconds does not open the page and fails as its
   budget.

There is no plain HTTP step. The tracker sends a Turnstile token with every lookup, and without one
the endpoint answers an empty object, which the adapter reads as a challenge. services.dpd.gr, which
DPD Greece's site links, serves a Cloudflare challenge before its own Turnstile form, so it is not
used.

## Reading the reply

mydpd.dpd.gr serves the same tracker script as DPD Romania's MyDPD, byte for byte, and its endpoint
answers in the same format: the barcode, the scans oldest first with Speedy's operation codes,
English wording, offset clocks, places and comments, the partner mappings and the shipment's phase.
A shipment that both hosts and Speedy's MySpeedy answer came back the same from each. The adapter
therefore reads the reply with [DPD Romania's parser](../dpd-ro/parser.ts) and stages scans with its
map, so the estimate, the Predict window, the masked signatory and an ACS hand-off are read as
[DPD Romania's README](../dpd-ro/README.md) describes. The reply must name the whole requested
waybill.

For a waybill it does not hold, the endpoint answers HTTP 404 with the Speedy group's Bulgarian
"Заявеният ресурс не съществува" page, which is not found. A shipment MyDPD no longer keeps gets a
404 whose reason is `shipment-data-no-longer-available`, which is an expired history. Other 404s, a
refused token's 406, blocked pages and malformed replies keep their own failure kinds.

## Numbers

DPD Greece's waybills are eleven digits, the Speedy group's format, and the ones seen start with 6
as Speedy's do. DPD Greece's MyDPD also answers Speedy waybills of shipments between countries.
Nothing in the number points to DPD Greece, so detection has no rule and the adapter is reached by
choosing the carrier. It takes any eleven digits. The samples and their sources are in
[`numbers.json`](numbers.json).

## Limitations

The tracker's Turnstile check turns the browser service away, as it does on the Speedy group's other
trackers: the page then asks the endpoint without a token, gets the empty object, and the lookup
fails as a challenge. The page also signs its request and sends what it saw of the browser and of
the mouse along with it, so a passed check alone may not be enough. Until a browser passes, only the
universal providers read these parcels.

No DPD Greece waybill that MyDPD still holds has been found. The archived one with Greek scans has
aged out, and the reply format was confirmed with a Speedy shipment that DPD Greece's MyDPD answers.
The endpoint also answered an empty object to a placeholder number asked with the page's token, so
an empty object stays a challenge, not a missing waybill. A route MyDPD removed would answer the
same 404 page as an unknown waybill.

## Links

Tracking links carry the number as `shipmentNumber`, on the `tracking` page of services.dpd.gr or
on the `track-shipment` page of www.dpd.gr.

## Live test

Set `DPD_GR_TRACKING_NUMBER` outside the repository and `FLARESOLVERR_URL` for the tracker page, and
run `npm run test:carriers:live -- carriers/dpd-gr/adapter.live.test.ts`. Optionally set
`DPD_GR_UNKNOWN_NUMBER` to check a not-found waybill.
