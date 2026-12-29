# Hellmann Worldwide Logistics

The adapter reads the anonymous road-package reply of Hellmann's [public tracker](https://www.hellmann.com/en/track-trace). It submits a twenty-digit NVE package reference to `/public/api/v1/road/search` on `public-road.tracking.hellmann.net` and requires that whole reference in the returned package list.

The reply tells of the whole shipment. The adapter gives the steps it has taken, in the words and order of the public page, and the stage of the last one. A step without a clock counts for the stage and is no scan. The clocks have no zone, so they stay wall clocks. A direct load goes by other steps, whose replies no sample shows, and keeps its current status alone, marked `summary_only`.

A shipment of several packages lists them all, as a rule without a status of their own, so its delivery counts for each. It doesn't when the reply says that a package is missing, when packages carry a status and the requested one's isn't delivered, or when the shipment went back to its sender. "In clarification" is left out: the public page shows it nowhere.

The announced delivery is the first the page would show: the hours of the delivery day, the day arranged with the recipient, a booked day, then the estimate. The road product is the result's service; the shipper's and recipient's references are not read. An NVE names its issuer, so its shape does not establish Hellmann ownership.

Shipment-number, air and sea searches are outside this adapter's scope. The separate postcode verification unlocks additional data and is not called. Generic API errors are not finalized as missing shipments.

The link opens a package's page on the road tracker itself. Any other reference goes to the search on `public.tracking.hellmann.net`, which also covers air and sea.

## Testing

`npm run test:carriers:live -- carriers/hellmann/adapter.live.test.ts` looks up a public sample; `HELLMANN_NUMBER` names another.
