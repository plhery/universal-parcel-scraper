# Ziegler

Ziegler road shipments are tracked on Easytrack.

Ziegler Group, founded in Brussels in 1908, forwards goods by road, air, sea and rail from its
branches in Belgium, France, Switzerland and other countries. Its road shipments are tracked on
Easytrack, which Dornach runs and which takes a tracking number without an account.

## Numbers

Easytrack's form takes eleven digits, the shipment's number, followed by eight more characters,
nineteen in all; the adapter takes eight letters or digits there. No public page shows a current
number, so there is no rule.

## How it works

1. `direct`: one POST, as the details page sends it, to
   `https://www.tzg-infocenter.com/easytrack/lib-php/get-details-envoi.php`: the number as
   `easy-ku`, the day's key as `easy-cd`, `en` as `easy-lg` and an empty `easy-mzc`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The key is the SHA-256, in hex, of the date as `yyyymmdd`. The page's script takes the browser's
date and the details page refuses another day's key, so the adapter takes the date in Paris.

The reply's `statut` says what it holds. NOT-FOUND is not found. OK with a shipment and no scan has
no history yet. ERROR, NO-CONNECT, a database failure page and Imperva's block pages are a tracker
that did not answer; a reply refusing the key is inconclusive. HTTP 429 is a rate limit, and
another HTTP answer an unavailable tracker.

## Notes

- `easy-mzc` takes the recipient's postcode, which only adds the shipper's and the recipient's
  names and places. The adapter sends none.
- The scans are `tabTracking`. Each has a time without a zone, kept as a wall clock and read day
  first, as Dornach's webhook documentation gives dates; a situation and a justification code,
  kept as `LIV/CFM`; and wording. The French road-freight codes in `statuses.json` stage a scan,
  as Heppner's tracker reads the same codes; other scans are staged by the shared wording rules.
- A shipment with a cancellation notice (`eventCancel`) is an exception. The estimated delivery
  date (`dateArrPrev`) is kept until the delivery or the return.
- The total weight, which the page shows in kilograms, is kept, and so is the signatory
  (`geo_sign`) once the shipment is delivered.
- The scans' comments, the delivering agency, the map's points, the volume, the references,
  the per-parcel scans, the documents and the invoices are not read.
- No public number is known to give a found reply: the found fixture is synthetic, in the layout
  the details page's script reads.

## Links

Easytrack opens a shipment from `?nttd=` followed by the number, computing the day's key in the
browser. A pasted link is read there; the catalog sends people to
Easytrack's form.

## Testing

Set `ZIEGLER_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/ziegler`. The not-found check asks an invented number, or
`ZIEGLER_UNKNOWN_NUMBER` when set.
