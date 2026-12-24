# C Chez Vous

Bulky retail orders delivered in France on a booked appointment or to a pickup point. Tracked
through the public order page, which shows an order (one or more parcels on a progress bar),
not a parcel journey.

## How it works

1. `direct`: one bounded `GET https://www.cchezvous.fr/suivi-colis/{reference}` with
   `redirect: 'manual'`. The server-rendered page embeds the whole order record as JSON in
   `<tracking :tracking-results="…">`; `parse()` reads it. No session, token or second request.
   - 404 or any 3xx is not-found: an unknown order is redirected back to the tracking form.
   - Other non-2xx is `UpstreamHttpError`.
   - "commande introuvable" in the page is not-found.

Accepted references, uppercased with spaces removed:

- an 8–15 character order reference containing a digit, underscores inside it aside: some shops' references
  hold one, and the page knows them only with it;
- an 11-character order + `--` + French postcode. Shared normalization strips punctuation, so
  the compact 16-character form is restored to the `--` form. An invalid postcode is rejected
  before any request.

## Notes

- Detection names C chez vous for four letters, two digits and four letters or digits only at
  low confidence, so recognition asks the order page. Other carriers' generated numbers, such
  as Hovership's, fall inside that shape. The page's example ends in letters, and four letters
  followed by six digits are other carriers' consignment numbers, so a reference ending in four
  digits is left out.
- Three letters, an underscore and six digits is a shop's reference its order page answered. No other
  carrier's number is known to have that shape, but the reference is the shop's, so the rule is low too.
- The order reference alone opens the page, so it is a credential: never log it, quote it in
  an issue or commit a real one.
- The reference is checked against both the embedded `package_number` and the one printed in
  the heading — a stale or generic render of the app shell would otherwise pass for the wrong
  order.
- The order's step is the least advanced of its parcels. Reporting a half-delivered order as
  delivered would stop notifications for the rest.
- The page's script titles and explains each step. A home delivery has five. Step 4, titled
  "En livraison", is the trip to the regional platform before the appointment, so it is
  `in_transit`, not out for delivery. Step 2 ("Prise de rendez-vous") is still `registered`:
  the appointment is being booked, nothing has shipped.
- A pickup-point order (`delivery_type` `EMP`) has no appointment step and six steps: step 5 is
  the order waiting at the point (`ready_for_pickup`) and step 6 its collection. Reading its
  step 5 as a home delivery's would report it delivered before it is collected.
- A `parcelStep` its order's set does not list makes the whole order `unknown` with no stage,
  so the sync records it for review. Clamping it to step 1 would claim the order has not
  started.
  Step 0 is the exception: the page's script shows it as step 1.
- The estimate is the latest parcel appointment day, dropped once delivered, with the window
  its parcels are booked in (`dateMessage`, `Entre 08h00 et 13h00`) as a Paris wall clock. A
  parcel on that day without a window it can read leaves the day alone.
- `history` is not declared: the page has no scan history and the single event restates the
  current step.
- `pickupName` and the parcel's `address` are the recipient's on a home delivery. On a pickup-point
  order the page links the two to the map beside the opening hours: they are the point's, told once
  the order waits there. The shop the page names under "Commandé sur" is the sender.
- A resold order (`R2C`, "Produit vendu sur") and a take-back (`REP`, "Mode de reprise") name no
  sender or recipient, as nothing says whose name the record holds. The appointment of a take-back is
  its collection's, so it is no delivery estimate.
- The record also carries the recipient's phone and e-mail, the shop's address and the ordered
  articles, which are not read; a test asserts none of them reaches the result.

## Limitations

- No scan history, locations, failure or return steps. A cancelled or failed order simply
  stops advancing.

## Testing

`npm run test:carriers:live -- carriers/c-chez-vous` (no env vars). The two
examples C Chez Vous prints under its tracking form are retired orders; the test asserts they
return not-found.
