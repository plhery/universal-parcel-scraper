# Pickupp

Pickupp is a Hong Kong delivery platform with door-to-door, four-hour, next-day and self
pick-up services. Its Singapore network is `pickupp-sg`, with its own site, tracker and number
suffix. The adapter reads the public order lookup the merchant portal's tracker asks.

## How it works

1. `direct`: `GET gateway.hk.pickupp.io/v2/public/backbone/order/?order_number={number}&source=MP`,
   without a key or session, with the portal's origin. The reply's `data.order` names its Pickupp
   number among `reference_numbers` and lists its timeline in `old_order_timeline`: an `action`
   code with its `time`, a `subject` and an `object`. An order the gateway does not hold gets HTTP
   400 with error type `020023`, "Order ID not found", read as not found.
2. `retry`: the same read once more after a request fails to reach the gateway or hangs. The first
   attempt gets half of the budget.

## Notes

- The Hong Kong and Singapore portals load one script and their gateways answer alike, so both
  adapters share [gateway.ts](gateway.ts), which reads and asks, and
  [vocabulary.ts](vocabulary.ts), which builds each status map. Each carrier keeps its number
  check, gateway, portal origin, time zone and statuses.
- The order's `PICKUPP` reference must be the number asked; another number is left open.
- Each action is described with the English label the portal's tracker shows for it, the same
  as Singapore's, and staged from [statuses.json](statuses.json), which also holds the labels
  of the Chinese version. The portal shows a courier's pick-up attempt that names no place as a
  pending pick-up, and so does the adapter. An action the portal does not label keeps its code
  as its description, without a stage.
- Times keep the offset the gateway states.
- The order also carries its pick-up and drop-off waypoints. The drop-off's contact and address are
  read, unless the order has several, and so is the courier the newest assignment names. The
  contacts' phones, the pick-up's address, the districts and coordinates are left out. So are the
  waypoints' time windows, as no reply shows whether a delivery keeps to them.

## Limitations

- The found path rests on the portal's script and on an archived reply of Pickupp's older public
  order lookup, which shows the timeline's entries. The only public sample, from Pickupp's API
  documentation, is not found, and no found reply of the current lookup has been seen.
- The order's own status and a failed attempt's reason are not read.
- No expected delivery, location, weight or proof of delivery.

## Numbers

A Pickupp order number is PU, twelve digits and the region code, HK in Hong Kong. Pickupp's API
documentation shows it. `pickupp-1` claims PU, twelve digits and HK; no other carrier uses that
layout.

## Links

`hk.pickupp.io/en/tracking?orderNumber={number}` opens one order, and so does the merchant
portal's tracking page, which the API returns as each order's tracking link. The `zh` pages are
the Chinese versions.

## Testing

Set `PICKUPP_TRACKING_NUMBER` and optionally `PICKUPP_UNKNOWN_NUMBER` outside the repository and
run `npm run test:carriers:live -- carriers/pickupp/adapter.live.test.ts`.
