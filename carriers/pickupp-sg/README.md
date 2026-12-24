# Pickupp Singapore

Pickupp Singapore is Pickupp's network in Singapore, with its own site, merchant portal and
order numbers. Hong Kong orders belong to `pickupp`. The adapter reads the public order lookup the
merchant portal's tracker asks.

## How it works

1. `direct`: `GET gateway.sg.pickupp.io/v2/public/backbone/order/?order_number={number}&source=MP`,
   without a key or session, with the portal's origin. The reply's `data.order` names its Pickupp
   number among `reference_numbers` and lists its timeline in `old_order_timeline`: an `action`
   code with its `time`, a `subject` and an `object`. An order the gateway does not hold gets HTTP
   400 with error type `020023`, "Order ID not found", read as not found.
2. `retry`: the same read once more after a request fails to reach the gateway or hangs. The first
   attempt gets half of the budget.

## Notes

- Pickupp Hong Kong's portal loads the same script and its gateway answers alike, so `pickupp`
  and this adapter share [gateway.ts](../pickupp/gateway.ts) and
  [vocabulary.ts](../pickupp/vocabulary.ts).
- The order's `PICKUPP` reference must be the number asked; another number is left open.
- Each action is described with the English label the portal's tracker shows for it and staged
  from [statuses.json](statuses.json). The portal shows a courier's pick-up attempt that names no
  place as a pending pick-up, and so does the adapter. An action the portal does not label keeps
  its code as its description, without a stage.
- Times keep the offset the gateway states.
- The order also carries its pick-up and drop-off waypoints. The drop-off's contact and address are
  read, unless the order has several, and so is the courier the newest assignment names. The
  contacts' phones, the pick-up's address, the districts and coordinates are left out. So are the
  waypoints' time windows, as no reply shows whether a delivery keeps to them.

## Limitations

- The found path rests on the portal's script and on an archived reply of Pickupp Hong Kong's
  older public order lookup, which shows the timeline's entries. The public Singapore samples are
  no longer found, and no found Singapore reply has been seen.
- The order's own status and a failed attempt's reason are not read.
- No expected delivery, location, weight or proof of delivery.

## Numbers

A Pickupp Singapore order number is PU, twelve digits and SG. Archived lookups on the
Singapore tracker show it. `pickupp-sg-1` claims PU, twelve digits and SG; no other carrier
uses that layout.

## Links

`sg.pickupp.io/tracking/?orderNumber={number}`, the address archived lookups use, opens one
order; the language pages and the merchant portal's tracking page read the same parameter.

## Testing

Set `PICKUPP_SG_TRACKING_NUMBER` and optionally `PICKUPP_SG_UNKNOWN_NUMBER` outside the repository
and run `npm run test:carriers:live -- carriers/pickupp-sg`.
