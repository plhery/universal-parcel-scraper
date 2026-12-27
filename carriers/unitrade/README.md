# Unitrade

Unitrade (Юнитрейд) of Moscow is a customs broker and international forwarder. For marketplace
sellers, mostly in China, it carries parcels from its warehouse in China through export and import
customs to Moscow, then to a pickup point or a courier. Recipients follow them on its UNI DIGITAL
LOGISTICS tracking page.

## Numbers

The tracker takes Unitrade's own track numbers and order or marketplace numbers. Its script reads
three letters or digits, seven digits and two letters or digits anywhere in what was typed as
Unitrade's own number, and anything else as another number. No public page shows a whole number
the tracker still answers, so there is no rule; the adapter takes 5 to 40 letters and digits with a
digit.

## How it works

1. `direct`: one `GET https://api.unitrade.space/v1/public/track-events`, as the tracking page at
   `https://unitrade.youtrack.info/` sends it, with no key, cookie or CAPTCHA: the number in a JSON
   array as `trackNumbers` when the page's test reads it as Unitrade's own, else as
   `externalNumbers`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply is an array with a card per number Unitrade holds. An empty array is not found, as the
page lists the number as not found; a card for another number is inconclusive, and a refused query,
a page instead of JSON or a redirect is a failure of its own.

The reply layout comes from the fields the tracking page's script reads: no public number has shown
a found reply, so the parser has been checked against synthetic replies only.

## Notes

- Events are numbered types. Each is worded as the page words its step, or by the type's name in
  the script where the page has no step for it, and staged by `statuses.json`. A type the script does
  not name is kept without words and never leads, as the page leaves it out.
- The page shows an "almost" event as the step it precedes and leaves that step's own event out; the
  adapter does the same.
- The page dates its first step, awaiting shipment to the warehouse, by the card's creation; the
  adapter adds that step from it when no event of its own dates it.
- A cancellation names its reason in the page's English wording.
- An event time with an offset is an instant; one without keeps its wall clock in `local_time`.
- The card has no places, so events have none.

## Links

The tracker reads numbers only from its form, so no address opens one parcel.

## Testing

Set `UNITRADE_TRACKING_NUMBER` outside the repository (and optionally `UNITRADE_UNKNOWN_NUMBER`) and
run `npm run test:carriers:live -- carriers/unitrade`.
