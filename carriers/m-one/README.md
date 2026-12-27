# M-ONE

M-ONE is the parcel courier of Serbia's Milšped group. It delivers in Serbia to the door and to
its parcel lockers, and, through the group's companies there, in Montenegro, where it runs
lockers too, North Macedonia and Albania. Tracked through the lookup the tracker on its home page
makes.

## How it works

1. `direct`: one `GET https://api.m-one.rs/api/statushistory/{number}` with
   `Accept: application/json`, as the home page's script sends it. It needs no cookie, token,
   key or browser. The JSON reply is an array with one row per scan, oldest first.
2. `retry`: the same request once more when the first fails to reach the service or hangs. The
   first try gets half of the budget, so the retry fits in the rest.

- An unknown number is HTTP 404 with no content type and a body that never ends. The bounded
  transport gives up on that body after a short look, so the answer comes at once and is read
  as not found. A 404 with a page or JSON in it is a moved route; other paths on the API answer
  HTTP 401 with `TOKEN_MISSING`.
- Every row repeats the number, and every row must name the whole number asked.
- Recognition makes the same request.

## Notes

- Each scan's `datumStatusa` is a wall clock to the second, with no zone; the page shows it as
  it is. The clocks stay `local_time`.
- The scan's code (`ST07`) decides its stage. The tracker words each code from its current code
  table, which M-ONE has reworded: archived replies show the line-haul vehicle where the same
  scans now read local transit.
- The home page shows only the newest status, with the sender, the recipient, the weight and
  the piece count. The API's history is kept with the weight, the destination country and the
  depot some scans name. `posiljalacMesto` and `primalacMesto`, places by their name, hold the
  sender's and the recipient's names, and the page shows them as such. A parcel sent to a locker
  has the locker in the recipient's place, named as in M-ONE's list of locations: it is the
  pickup point while the parcel waits there or once it was collected there, never a recipient.
- When its lookup fails, the page shows a fixed delivered reply for a sample number. The
  adapter reads only the API.
- The reply names no partner and no other number, so there is no hand-off.

## Limitations

- No instants or estimate, and no name for the parcel shop a parcel waits in.
- m-one.rs sends its certificate without the intermediate one, so a client that does not fetch
  the missing certificate, such as Node or headless Chromium, cannot open the tracking link. The
  API's own host sends its whole chain.

## Numbers

M-ONE's own numbers are the letters RS and thirteen digits. Every parcel seen with that shape has
been M-ONE's, and no other carrier's rule takes it, so `m-one-rs` names M-ONE at once. Its parcels also carry numbers in the UPU S10 layout with Serbia's
code, the layout Pošta Srbije uses, in its PL series. Detection names Pošta Srbije for the C, E, L
and R series and its PE, PM and PX parcels, its own, and keeps the others but `PL01` postal, where a valid S10 number with that code also
suggests M-ONE (`m-one-s10`) after Pošta Srbije, and recognition asks both. For `PL01`, the opening
of M-ONE's own serials in that series, `m-one-pl01` puts M-ONE first. The adapter also takes
RS and twelve digits, the shape of the number in the page's fixed reply, which the API does not
know. Some parcels in Serbia carry ten digits starting with `605`, which the API answers under
the same number. `m-one-605` suggests M-ONE for them. A lookup from a country M-ONE delivers in
asks it early, one from elsewhere once the other candidates have missed. The samples and their
sources are in [`numbers.json`](numbers.json).

## Links

The home page reads a number from its bare query string, `m-one.rs/en?{number}`, and opens that
parcel's status. Such a link names M-ONE only for a number of one of its three shapes.

## Testing

`npm run test:carriers:live -- carriers/m-one`, with `M_ONE_TRACKING_NUMBER` and optionally
`M_ONE_UNKNOWN_NUMBER` set outside the repository.
