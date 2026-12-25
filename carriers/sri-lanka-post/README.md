# Sri Lanka Post

Sri Lanka Post parcels use enabled universal providers. There is no dedicated adapter.

## Numbers

Sri Lanka Post items carry UPU S10 numbers ending in `LK`. Generic postal detection handles
them, so no rule of its own claims them. Its courier service also gives six-digit counter
references, too generic to claim.

## Why there is no adapter

No public courier barcode has shown a found reply from the SL Post Courier tracker, which answers
only behind a picture code, so its history layout is unknown.

## Links

The trackers on slpmail.slpost.gov.lk and bepost.lk take the number in a form post, so no
address opens one item.

## Guest tracking

The SL Post Courier tracker on slpmail.slpost.gov.lk answers only after its form is posted with
a five-letter picture code tied to the page's session. The code is case-sensitive. A carrier-specific
bitmap font matcher can preserve its case and submit `barcode`, `input` and `Submit=Search` to
`/track/index.php` in the same session. A miss echoes the whole barcode with
"No tracking information is available".

Its item-list form asks for the counter receipt's number and passcode instead. The Cash on
Delivery tracker on bepost.lk needs no picture code, only the page's CSRF token, but holds only COD
items, so its "No record found" says nothing about other mail. For mail abroad, Sri Lanka Post's
site links UPU's Global Track & Trace, a universal provider here.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
