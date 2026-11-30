# Easyship

Easyship is a shipping platform whose labels carry its own shipment id: `ES`, the origin
country's code and digits. eBay's `ESUS` numbers, for eBay Standard Envelope and eBay
International Standard Delivery, are such ids. The adapter reads Easyship's public tracking
page, which follows the courier it hands the shipment to.

## How it works

1. `trawl`: TRAWL opens `trackmyshipment.co/shipment-tracking/<id>` behind Cloudflare, and its
   Easyship helper lets only the page's own `api.easyship.com/api/v1/track/<id>` lookup out.
   The lookup needs the page's reCAPTCHA v3 token, and its reply comes back compressed with
   brotli, which only the browser decodes. The helper passes on the tracking fields of that
   reply; a refused token gets one reload.

## Notes

- `ESUS` and nine digits name Easyship outright: its tracker binds eBay's domestic envelopes,
  handed to USPS, and its international parcels, handed to Asendia, whose own tracker no
  longer finds the older ones. Ids from other origins are accepted but not detected, since no
  public sample of them answers.
- Each scan's `checkpoint_time` ends in `Z`, but the tracking page prints the same digits as
  the scan's time, and USPS's scans read as local times there. Scans keep that wall clock
  and no instant.
- Scans keep the courier's wording, staged by the shared rules, and its place.
- The courier Easyship names becomes `delivery_carrier`, with its own number as
  `delivery_tracking_number` when it differs from the Easyship id.
- An unknown id answers HTTP 404 `Shipment is not found`. A refused token answers 404 too,
  with `Something went wrong`, and is a challenge.

## Limitations

- Without TRAWL there is no lookup: the API refuses calls without the page's token.
- The seller, insurance, destination town, postcodes, coordinates and delivery estimate are
  not read.

## Testing

`EASYSHIP_TRACKING_NUMBER=<id> EASYSHIP_UNKNOWN_NUMBER=<id> npm run test:carriers:live -- carriers/easyship`
