# Kazpost

Tracks Kazpost items through the tracking API its page on post.kz reads.

## How it works

1. `direct`: `GET https://post.kz/external-api/tracking/api/v2/{number}` for the item's summary
   and `GET .../{number}/events` for its scans, sent together in Russian. They need no account,
   cookie, token, key or browser. Either reply can take seconds longer than usual.
2. `retry`: a lookup that fails to reach the API, hangs or meets a gateway timeout (502 or 504)
   is sent once more within the budget. The first try gets half of the budget.

- The API's notice that it has no information on the requested number, which it writes in the
  request's language, Russian unless Kazakh or English is asked for, is not found. Another
  notice is inconclusive, and so is a history that does not know an item its summary knows.
  A 403 or a block page is a challenge, even with HTTP 200. A 404 or a redirect is a moved
  route, and a reply that is not JSON is a schema error.
- Both replies must carry the whole requested code. Recognition makes the same requests.

## Notes

- A scan carries a code; the page words it from its dictionary at
  `post.kz/static/new_mappings.json` and its Russian translations, and the adapter maps the code.
  A code the dictionary does not word shows as itself, without a stage.
- The dictionary hides bag, list, act and customs register scans. The adapter drops them too.
- A code ending `_UNDO` corrects an earlier scan. The adapter cancels the latest earlier scan of
  that code, on the same `_I` or `_O` leg when the correction names one, then drops both.
- `Delivered` means the item reached the pickup point, not that the recipient has it.
- An item whose history holds no scan the page shows answers with its summary's status and code
  alone, marked `summary_only`. One the sender announced and Kazpost doesn't have yet (`RCV_INFO`) answers
  that way too, with no date and no one's name, and reads as registered. Recognition takes it for Kazpost's,
  since a number Kazpost doesn't hold gets the notice above.
- The summary gives the weight in kilograms and the receiver's name (`receiver_name`), address with
  its postcode (`receiver_address`) and country, and the sender's name (`sender_name`). A lone "1" or
  "Не указан" in place of one is no name. The sender's address and the receiver's phone number, also at
  the end of the name or the address, are not read.
- A scan's place is its office and the town, with the region or the city of a village, out of the office's
  whole address; the pickup point keeps the street.
- A scan's date and time are the office's wall clock, with no zone, so the clocks stay
  `local_time`.
- Abroad, a scan names the foreign post, "VPS", as its office and town, so it has no place. Its
  clock is the foreign office's, the time that post gives the same scan. The acceptance, the arrival at the
  office of exchange and the dispatch of an item to Kazakhstan are on the clock of the country that numbered it,
  as the last two letters of its number say. A scan of or in the destination
  country ("…страны назначения") is read on the destination's clock, and the scans after it too. In the
  United States the delivery office's scans (the parcel's arrival there, the round, a failed attempt, the wait
  for collection and the delivery) are on the clock of the state the receiver's ZIP code gives.
- The office a ready scan waits at is the pickup point, and stays so for an item collected there.
- While the item waits there, one more request asks the [office finder of post.kz](https://post.kz/departments) for the
  offices of that name, and the office's schedule gives the `pickup_hours` ([offices.ts](offices.ts)). Villages share
  names, so the office's postcode has to be the scan's, or its house number when the scan has no postcode. An
  office described as closed (`status_desc`) and a schedule that can't be read as a whole give no hours.

## Limitations

- The API has no ETA, service name or delivery instant with a zone.
- Older items drop out of the tracker's records and then read as not found.
- The adapter takes only S10 codes with a valid check digit.

## Numbers

Kazpost prints UPU S10 numbers ending in `KZ`. Archived lookups on post.kz show Kazpost items
starting `EL` and `GH`, and customers quote `RR` registered items. The adapter takes S10 codes
from any post with a valid check digit, which the API looks up as it does Kazpost's own;
anything else is invalid without a request.

Kazpost's tracker returns the journey of the items it sends abroad: parcels, EMS, letters,
registered items and its `A`, `D`, `G`, `P` and `U` series. So `kazpost-own` names Kazpost for S10
codes ending `KZ` that start A, C, D, E, G, L, P, R or U, as for the neighbouring posts; PZ, one of
Chronopost's own prefixes, names neither. For the other `KZ` codes the
issuer does not establish who delivers them: they stay with the generic postal carrier, and
`kazpost-s10`, at low confidence, makes preflight ask Kazpost about them. Mail from abroad reaches Kazpost when a caller
or a provider names it. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

post.kz opens one parcel at `/services/postal/{number}`. Older lookups opened it at
`/mail/search/track/{number}/detail`, or without `/detail`; that route now shows the page's
not-found view. The former tracker at track.kazpost.kz sends visitors to post.kz.

## Testing

`npm run test:carriers:live -- carriers/kazpost`, with `KAZPOST_TRACKING_NUMBER` set outside the
repository. Optionally set `KAZPOST_INBOUND_NUMBER` to check mail from abroad and
`KAZPOST_UNKNOWN_NUMBER` to check a code the tracker does not know.
