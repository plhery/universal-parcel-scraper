# ICS Couriers

ICS Couriers shipments are tracked on its tracker, which PSP-Express runs.

ICS Couriers, ТОВ «Інтернешнл Кур'єр Сервіс» (International Courier Service) of Kyiv, is a
Ukrainian international express carrier and forwarder for documents, parcels and freight by air,
road, rail and sea, cleared through its own customs terminal.

## Numbers

Its tracking page takes a shipment's tracking number. No public page shows a whole number or its
layout, so there is no rule.

## How it works

Its tracking page is a white-label of the tracker of PSP-Express, another Ukrainian international
carrier: it asks `my.psp-express.com/api/ics-couriers/shipment/{number}`, without a session or CAPTCHA,
for the shipment's statuses, each with its time, wording, country and the PSP-Express subdivision. The
adapter asks the same address. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the message "Відправлення не знайдено !" ("shipment not found") is a number the tracker
  does not hold: not found.
- A shipment without statuses has no history yet.
- Another refusal is inconclusive. HTTP 429 is a rate limit, and another HTTP answer, a 404 without the
  tracker's message included, an unavailable tracker.

## Notes

- Statuses carry no codes, so the shared wording rules stage them.
- A status's time with an offset is an instant; one without it is kept as a wall clock.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script
  reads, and no rule offers ICS Couriers.

## Links

Its tracker takes numbers only through its form, so no address opens one shipment.

## Testing

Set `ICS_COURIERS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/ics-couriers-ua`. The not-found check asks an invented number, or
`ICS_COURIERS_UNKNOWN_NUMBER` when set.
