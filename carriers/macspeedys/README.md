# MacSpeedy's

MacSpeedy's Messengers Ltd of Rhodespark, Lusaka, ships parcels bought in the United States, the
United Kingdom and South Africa to Zambia and delivers parcels within Lusaka and across Zambia. It
is on ZICTA's [list of licensed postal and courier
operators](https://www.zicta.zm/media/publications).

## How it works

1. `direct`: `GET https://www.macspeedys.com/` for the token its tracking form's script carries, then
   `GET /wp-content/plugins/Macspeedys/public/ajax.php?action=track_parcels&token=…&tracking_number=…`,
   the request the form makes. No cookie or account.
2. `retry`: one more pair of reads after a network failure or a timeout. The first gets half of the
   budget.

- The plugin answers with a list. An empty one is not found: the page then says nothing was found and
  that the parcel may still be on its way to the depot. Otherwise the page shows the first parcel's
  number, status, origin and destination; the adapter keeps only a parcel under the whole number asked.
- A token WordPress no longer accepts gets HTTP 403 and its "link you followed has expired" answer,
  an unavailable tracker; a page without the token is a schema failure, another 403 a challenge and
  HTTP 429 a rate limit.

## Numbers

Customers give the site the numbers shops and couriers abroad gave their parcels, so the adapter takes
any six to forty letters or digits. No public page shows one, so there is no rule.

## Notes

- The reply has a status and no history or time, so the result is a summary. Its statuses are free
  text whose vocabulary no public page shows, so the adapter gives them no stage.
- The destination is kept when it is a country: nothing tells whether a town there is the recipient's or a
  depot's. The origin is left out; the result has no place for it.
- A parcel's details page needs an account.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape
  the form's script reads.

## Links

The form reads the number only from its field, so no address opens one parcel.

## Testing

Set `MACSPEEDYS_TRACKING_NUMBER` and `MACSPEEDYS_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/macspeedys`.
