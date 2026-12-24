# PostaPlus

Tracks waybills of PostaPlus, a courier in Kuwait, the United Arab Emirates and Bahrain. The tracking form on the
home page of www.postaplus.com posts its numbers to the site's own `ShipmentTracking` service.

## How it works

1. `direct`: one POST of `[{"ShipmentNo": number}]` to `/api/postastagingservices/ShipmentTracking`, as the home
   page's script sends it, with `timeZoneId=UTC`. The reply has a row per waybill with a summary (`st`) and the
   scans (`dt`), each with an event code, a wording, a station and a time. A waybill the service does not hold gets
   `response` `FAILED` and `NO DATA FOUND` on every row, the only not-found.
2. `retry`: the same request once more after it fails to reach the site or hangs.

The service needs no key, session or CAPTCHA. Recognition asks the same lookup.

## Notes

- The service gives times on the zone `timeZoneId` names, a Windows zone id, and on each station's own clock
  without one, as the page asks. Asking for UTC makes every scan an instant, so scans from stations in different
  zones keep their order.
- Scans are staged by their event code, else by their wording as the shipment details page shows it, else by the
  shared wording rules.
- A delivery's note carries the signer's name, which the details page also appends to the delivery's wording. It
  is the signer, and the wording keeps none. Where they signed and the other notes, such as a flight's arrival,
  are not read.
- The service also takes the shipper's references (`Reference1`, `Reference2`); the adapter asks by waybill only.

## Numbers

PostaPlus waybills are twelve digits. Detection does not claim them, because many carriers print bare twelve-digit
numbers: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The home page's tracking form opens one waybill from `?trackid={number}&trackby=awb`. Older links use `sno` on
`Customer/ShipmentDetails.aspx`; the library reads both.

## Testing

Set `POSTAPLUS_TRACKING_NUMBER` (and `POSTAPLUS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/postaplus`.
