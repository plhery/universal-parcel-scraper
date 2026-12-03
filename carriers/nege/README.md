# SST Express

SST Express parcels are tracked on its own tracker.

SST Express (Skubių siuntų tarnyba) is the brand of UAB Nėgė, a Kaunas courier delivering next-day parcels and
pallets across Lithuania from its regional terminals, with road freight to Latvia, Estonia and Poland. Its site
is sst.lt; the older nege.lt still runs.

## Numbers

Its tracking number is the waybill number, and the older tracker takes seven or ten characters. No public page
shows one, and short runs of digits are shared by other carriers, so there is no rule.

## How it works

The tracking page asks `sst.lt/api/tracking?number=` for one number without a session or CAPTCHA. The reply
echoes the number and gives a flag and a time for each milestone: picked up from the sender, at a terminal, at
the warehouse, taken from the terminal, which the page calls leaving Lithuania for a recipient abroad, arrived
in the destination country, shown only then, and delivered. The adapter keeps the dated milestones the reply
marks reached, in the page's Lithuanian wording, and takes the parcel's stage from the furthest one, as the
page's progress rail does. A lookup that fails to reach the tracker or hangs gets one more try.

- HTTP 404 with the error `Siuntos numeris nerastas`, "shipment number not found", is not found.
- A shipment with no milestone reached, or none dated, has no history yet.
- `overhead` set to true means the client has used up its hourly lookups: a rate limit, as is HTTP 429. Another
  error, a reply without the number or for another one is inconclusive, and another HTTP answer, or a 404
  without the tracker's error, an unavailable tracker.

## Notes

- The milestones carry no wording of their own: `statuses.json` maps each field to the page's heading and a
  stage. Taken from the terminal stays in transit, since the page does not say it is the delivery round.
- A milestone's time without an offset is kept as a wall clock, as the page shows it.
- The older nege.lt's `shipments.php?number=` reads the same records and answers an unknown number with HTTP 200
  and no `number` key; the adapter asks the newer route.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads,
  and no rule offers SST Express.

## Links

The tracking page opens a number from its path, `/sekti/<number>`, also under `/en/`.

## Testing

Set `NEGE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/nege`. The not-found check asks an invented number, or
`NEGE_UNKNOWN_NUMBER` when set.
