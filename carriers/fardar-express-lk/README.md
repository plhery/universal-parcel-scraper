# Fardar Express Domestic

Fardar Express Domestic is a Sri Lankan courier with branches in all twenty-five districts, set up
with the Chinese courier Fardar International. Tracked through the tracking box on its home page.

## How it works

1. `direct`: one POST of `track_number={number}` to `https://www.fdedomestic.com/track.php`, the
   request the home page's tracking box sends. It needs no session or credentials.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets
   half of the budget, so the retry fits in the rest.

- The reply must name the requested whole tracking id; another id is inconclusive. "Parcel not
  found in our system" is not found. A block page, a refusal, a rate limit or a redirect is never
  not found.
- Detection does not offer the carrier, so preflight does not ask the adapter.

## Notes

- The reply is the parcel's current status, the branch that holds or delivered it and the instant
  of that update. The adapter returns it as a single event with the branch as its location.
- The clock has no offset; it is Colombo time for this domestic service.

## Limitations

- No history, estimate, service or proof of delivery.

## Numbers

The one public tracking id is IND and seven digits. The tracking box takes other prefixes and bare
digits too, so no rule claims the shape. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

The tracking box shows the answer in a pop-up, so there are no tracking links.

## Testing

`npm run test:carriers:live -- carriers/fardar-express-lk`, with
`FARDAR_EXPRESS_LK_TRACKING_NUMBER` and optionally `FARDAR_EXPRESS_LK_UNKNOWN_NUMBER` set outside
the repository.
