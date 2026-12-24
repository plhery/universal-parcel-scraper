# Manga Freight

Manga Freight is an Auckland courier delivering across New Zealand. Its tracking page, `mangafreight.co.nz/tracking/`,
embeds a page served from `manga.tsbcentral.co.nz`, which reads the delivery task's events.

## How it works

1. `direct`: one `GET https://manga.tsbcentral.co.nz/api/task-events?order={number}`, the request the embedded page
   makes, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The reply is the task's list of events. An empty list is a number the firm holds nothing under.
- Events are read as the page reads them: sorted by time, without the driver's position, edits and withdrawn
  assignments, and with only the newest assignment not withdrawn after it. Each takes the page's title and the stage
  it tells ([statuses.json](statuses.json)); an event the page does not name is titled from its name and staged by the
  shared wording rules.
- The events also carry the task's details, from which the page shows the delivery instructions under a failed
  attempt. They are read as the delivery note. The driver, an internal id, is not.
- A time with an offset is kept as an instant; one without is kept as a wall clock.

## Limitations

- No Manga Freight parcel has been seen found under a public number: the found reply is read as the tracking page
  reads it. The live check covers the route and its not-found answer.
- No place, delivery estimate or weight.
- The firm's page drops a number given in its address, so the catalog's tracking link opens the embedded page,
  which looks the number up on load.

## Numbers

No public page shows a Manga Freight number, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes what the page's form takes: an
internal reference after `#`, or a number starting with SO, TSB, AKL, WLG, CHC or MF.

## Testing

Set `MANGA_FREIGHT_TRACKING_NUMBER` (and `MANGA_FREIGHT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/manga-freight`.
