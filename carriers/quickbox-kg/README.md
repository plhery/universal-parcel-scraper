# QuickBox

QuickBox parcels use enabled universal providers. There is no dedicated adapter.

QuickBox is a Kyrgyz courier that runs its own line from Guangzhou to Bishkek for online orders and
delivers them in Bishkek, Osh and other cities.

## Numbers

No public page shows a QuickBox number, so there is no rule.

## Why there is no adapter

Its tracking page posts the number to the `informationTrackOfMailNo` service of the borurio TMS at
`tms.borurio.com`, with the business code and host the page names and no key. An unknown number
gets an empty `data`; a found one carries a status code and rows with a Russian description and a
time. No public number is known to check its tracker's replies against.

## Links

The tracker posts the number and shows the answer on the same page, so there are no tracking links.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
