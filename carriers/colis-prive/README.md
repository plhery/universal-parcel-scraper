# Colis Privé

French private parcel network (door, relay point, locker), also delivering in
Belgium and Luxembourg. Tracked by parsing
the public "Mon Colis" detail page, which needs the shipment number plus the
recipient's postcode.

## How it works

1. `direct`: one GET of
   `https://www.colisprive.com/moncolis/pages/DetailColis.aspx?numColis={number}{postcode}&lang=fr`
   with `redirect: 'manual'`. No session, token or JSON feed: the page is
   server-rendered HTML.
   - A 404 or any other 3xx is not-found (`ColisPriveTrackingError`): an
     unknown shipment is bounced to the search page instead of answering 404.
   - A redirect to the same page and query on another `colisprive.com` host is
     followed once: the bare domain sends every request to `www` with a 308,
     which is the site moving, not the not-found bounce.
   - Other non-2xx statuses throw `UpstreamHttpError`.
2. `parse()` reads `.divDesti`, the recipient's name and address, then removes it,
   requires the `.BandeauInfoColis` banner, checks the displayed 12-character number
   matches the credential, then reads the status banner, the sender the heading names, the
   timeline rows and the relay's block.

## Notes

- The credential is 12 alphanumerics followed by the recipient's postcode:
  five digits in France, four in Belgium, bare or after `B`, or `L` and four
  digits in Luxembourg. Luxembourg's four digits without the `L` are passed on
  but unconfirmed. Colis Privé's own links carry it as one value, and its search form
  asks for the postcode in a separate field. The adapter takes either: the
  postcode at the end of the number, or a bare 12-character number with the
  `postcode` input. A written prefix such as `B-1000` or `LU 1234` becomes the
  letter. The page never opens without the postcode, so a bare number with no
  postcode is `input_required`. The catalog link writes the postcode the same way; without
  one it ends on Colis Privé's home page.
- An origin that names Colis Privé as its last mile gives no postcode, and some, as Shouwu's relayed
  notices, no number either, so the hand-off asks Colis Privé only about a number written with the
  postcode after it. Recognition's pattern says the same, so a consumer can offer the postcode field
  for a bare number that no carrier it can ask knows.
- Twelve characters, or twelve and five digits, are printed by carriers everywhere. Colis Privé
  delivers only in France, Belgium and Luxembourg, so recognition asks it about them for a
  reader elsewhere only once every other candidate has missed (`servedCountriesOnly`).
- Twelve digits from `51` or `52` followed by a French postcode have been Colis Privé's on every
  parcel seen, like the forum's numbers in `numbers.json`, and no other carrier's rule takes them,
  so `colis-prive-3` names Colis Privé with high confidence and recognition is not asked. Colis
  Privé often holds such a label only hours after it is printed, after recognition has given up.
- The postcode is what opens the page, so treat the whole value as a secret:
  never log it, quote it in an issue or put it in a fixture or `numbers.json`.
  The corpus keeps bare 12-character numbers only.
- Detection takes the twelve characters only as at most two letters and then digits, or as a
  digit, a letter and ten digits, the shapes of every known number. Three letters or more open other carriers' numbers, such as
  Yanwen's `YW` with a hub code, YWE, BYT, GOFO's `GF` or `CI` with a country code, Cainiao's
  `CNG` and DobroPost's `DBRPST`, even when they end in five digits. The adapter still takes
  any twelve letters and digits from a link or a chosen carrier.
- `.divDesti` lists the recipient's name, street, and postcode and town, one per line. Some
  pages leave the name out and open at the street, which ends with its number in Belgium: a first
  line with a house number, or that opens with a kind of street, is no name. Five digits or more are
  no house number but one that a sender writes behind the name. The block is
  read on its own and then removed, not filtered afterwards: a later selector can forget a
  filter, not a removal.
- The page never names the country, so the destination comes from the postcode that opened it: five
  digits are France, or Monaco for its one postcode, and the letter tells Belgium from Luxembourg.
  Without a letter the address's town does. A French overseas postcode gives no destination.
- A page for another shipment is a schema error, never a result.
- The timeline prints `DD/MM/YYYY` with no clock, so each scan keeps its day alone in
  `local_time` and the catalog marks its scans as dated by day by design. `dateKey()`
  rejects impossible dates. Same-day events keep page order, but for a day whose rows are all
  steps to the delivery (`STEPS`): the page can list the arrival at the agency before the
  parcel was taken in.
- The status banner can lag the timeline. A banner repeating an older row's wording while the
  newest row says something else gives way to the newest row, as the status and its text. A
  banner the page's first row repeats stands: the page lists a scan recorded late, such as a
  delivery, above the rows already there, with the day of the scan, which can be before theirs.
  The parcel's intake is the exception: Colis Privé can record it hours after the arrival at the
  agency, and its banner then goes back to it while the parcel stays at the agency.
- Wording only, no status codes. Exception and return phrases are checked before
  delivery ones, because "nous avons tenté de livrer" contains "livrer".
- "subi un retard" is a delay with no attempt told, so it maps to `in_transit`.
- A relay that kept the parcel for its ten days sends it back: "nous allons renvoyer" and "a été renvoyé à
  l'expéditeur" are the return under way, an exception, not the parcel back with its sender.
- "est pris en charge par Colis Privé" is Colis Privé's first scan of the parcel, so it maps to
  `accepted`. A shipping partner's rows before it, and the notice that Colis Privé will take the parcel,
  stay in transit, and so does the same row once the parcel has moved, as after it came back from
  Colissimo.
- Rows announcing a confirmed appointment or a relay drop-off end with the
  planned day, which becomes the delivery estimate. It is dropped once the
  parcel is delivered, waiting, held or returned, or a later row passes it. The banner's "Date RDV" is
  the courier's next visit and goes first. After a missed delivery it alone gives the estimate.
- Beside "Définir une date de livraison" the page can say that the parcel was sent back to its sender
  when the status says only "Incident", so the result then says that the return is under way.
- The pickup point is the "Colis relais" block's name and address, while the parcel waits there, once it was
  collected there or while the relay drop-off is the last thing announced before or during the courier's
  round. The page also keeps the block after a return to the sender or a change of relay, so it is not read
  then, nor for a parcel brought to the door or collected after such a change. The relay's
  number and opening hours are left out, and so is the hidden `hfNPAI` flag, which the page explains nowhere.
- The heading's "expédié par" names the sender. A lone dot and `B2C` name nobody.
- Unmatched wording gets no stage; the sync classifies it and records it for
  review.
- `ColisPriveTrackingError` stays a named `NotFoundError` subclass: host sync
  tests and the live suite match on its name, and `error_type` is a Sentry label.

## Rejected approaches

- Accepting the postcode only as a separate input: the combined value is what
  stored parcels and Colis Privé's links hold, so both forms stay accepted.
- Detecting the 12-plus-four-digit form from a typed number: any 16-character
  number ending in four digits would suggest Colis Privé. It arrives through
  Colis Privé's links or a chosen carrier instead.
- Treating the 3xx bounce as a transport failure: it is the provider's stable
  not-found answer.

## Limitations

- The page has no scan location or weight.
- Undocumented HTML; markup changes fail loudly as schema errors.

## Testing

`npm run test:carriers:live -- testing/frenchDirectCarriers.live.test.ts`
(no env vars) checks a wrong number maps to a clean not-found.
