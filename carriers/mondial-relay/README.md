# Mondial Relay

French parcel-shop network (last mile in FR, BE, ES, LU, PT, NL). Tracked through
the consumer app's backend when an InPost account is configured, else through
the French recipient website in a real browser, because Cloudflare blocks
direct requests to that flow.

In Spain and Portugal the network trades as InPost: `inpost.es` and `inpost.pt` run its site
and tracker, with the same 8-character shipment numbers. InPost's own hub also serves Portugal,
so only the Spanish names resolve here. InPost Spain's own `FV` numbers are read from
`inpost.es` over plain HTTP.

## How it works

1. `app` (only with `MONDIAL_RELAY_REFRESH_TOKEN`): the app backend, signed in
   as one InPost account. See [Mobile API](#mobile-api).
   - Search `parcels-search` for the 8-digit shipment and the postcode. A label
     barcode is searched by its brand and shipment (`shipmentUid`) alone: the
     checksummed barcode is the credential, as on the website.
   - The search must single out one shipment UID whose shipment (and brand, for
     10- and 12-digit forms) matches the input. Otherwise the step is
     inconclusive: the app filters on the recipient postcode only, while the
     website also accepts the sender's.
   - Read `parcels-detail` for that UID: the headline (`stepHint`), then the
     dated events of each milestone, then the highest dated milestone.
   - Any failure (refused sign-in, rate limit, unexpected reply) hands the
     lookup to `trawl`.
   - The app gives no delivery estimate. For a parcel on its way (accepted, in
     transit, in customs or out for delivery) the website is read too, through
     `trawl`'s requests, and its estimate, the destination and the network that has the parcel are
     added. Without a browser service, or when the website fails or takes more than 15 seconds, the
     app's answer stands without an estimate: lookups run one at a time, so a hanging read would
     hold the ones behind it.
     The website's estimate must fall on or after the latest app scan's day in Paris.
     A caller's `knownEstimate` whose day is after today in Paris stands in its
     place, and the website is not read, while the app shows no scan newer than
     the estimate's `lastUpdate`.
   - The app leaves the delivery point out for most parcels waiting at one, and the
     website names it: it is read the same way for such a parcel, once per arrival,
     or again after an hour when it could not tell, and the point, the destination and the
     network that has the parcel are added.
2. `trawl`: requests through the browser service, on one solved identity.
   - Load `/suivi-de-colis/` and read the `token` attribute of `#tracking` from
     the captured response body (`trawlBody()`), not the rendered HTML: the Vue
     app replaces that root as soon as it boots.
   - Call `GET /api/tracking?shipment=…&postcode=…&brand=…&codePays=fr` with the
     token as `RequestVerificationToken`, as the official bundle does. Check the
     answered URL still names the same shipment, postcode and brand.
   - The token serves the lookups of the next half hour, which make the call
     alone: the browser service replays the site's saved session, with which
     the token stays good, and the page takes several seconds to load against
     about one for the call. A call on a kept token that fails or does not show
     the parcel is made again after loading the page.
3. Parse the JSON from the captured body or the `<pre>` a browser navigation
   wraps it in. `Expedition.Numero` must match the requested number or its
   embedded 8-digit shipment before anything else is read.

An InPost Spain number (`FV` and eight digits) takes neither step:

1. `inpost-es`: load `https://www.inpost.es/seguimiento-del-envio?parcelNumber=…`,
   which the server renders with no cookie or bot check, and read the props of
   its tracking component. Both `parcelNumber` and `trackingDetails.packageId`
   must be the number asked.
2. `retry`: one more read when the page cannot be reached or hangs.

A parcel Mondial Relay hands to another network has its last mile in InPost's
[tracking hub](../inpost/README.md), which Mondial Relay's app and website stop short of: a
parcel from Spain for Italy, delivered by InPost there, shows its out-for-delivery scan only in
the hub. After either step, a label (26 digits, its 14-digit head or the 12-digit form) whose
parcel is neither delivered nor returned is asked of the hub by its first twelve digits, which
the hub echoes, within five seconds. The hub lists Mondial Relay's scans at the same instants in
its own words. When it names a destination outside Mondial Relay's own last mile (FR, BE, LU, ES,
PT, NL), its scans after Mondial Relay's newest are added and set the status. They keep the hub's
English wording without its code, since InPost Spain's page gives the same codes other meanings;
the parcel app's review reads that wording through InPost's map. A hub that fails, hangs or does
not know the parcel leaves the answer as it is.

A customer-reported association between references does not override this
identity check. Outbound and return legs keep separate tracking identities;
references with an unresolved prefix remain corpus evidence.

Without the app step or a browser service (`FLARESOLVERR_URL`) the lookup fails
at once with a `ChallengeError`. Lookups are serialized per adapter instance
(`singleFlight`) so the token and the API call stay on one browser identity. Errors: warning
reply → `NotFoundError`; no token → `ChallengeError`; 8-digit shipment without
a postcode or the shop's link, or with only the first four digits of a Portuguese one →
`InputRequiredError`; malformed number, or the website's "Le numéro d'expédition est
invalide" error for a number it does not issue → `InvalidInputError`; a reply for another
shipment → `SchemaError`.

## Notes

- Credentials: an 8-digit shipment needs the recipient postcode, typed
  separately or, for a French one, appended. 10- and 12-digit forms are a
  2-digit brand plus the 8-digit shipment (plus parcel sequence) and need no
  postcode: the website hides its field for them and finds them with none or a
  wrong one, so a postcode typed for them is not sent. The API echoes only the
  8-digit shipment.
- The postcode is compared with the recipient's, in any country's format: a
  Belgian recipient gives a Belgian one. `codePays` only picks the reply's
  language (the same parcel is found under `fr`, `be`, `pt` or none) and stays
  `fr`, which the parsers read. A wrong postcode, whatever its shape, is a "no
  parcel" warning.
- For a reader of Spanish or Portuguese, the website's scans are worded with the
  sentences it gives under `es` or `pt` (`language.ts`); `en`, `de` and `it`
  answer in French. Its Dutch is left out: it words the last leg, which home
  deliveries share, as a way to a pickup point. Sentences outside the table, the app's
  wording and InPost's coded scans keep their own. The Spanish for a parcel
  taken in at a site leaves the site out, which the scan keeps as its location.
  The status map, scan templates and event identity read each worded scan as
  its French.
- A Portuguese postcode is held as `1234-567`. The website finds the parcel only
  in that form and the app also without the hyphen, so seven digits are sent
  hyphenated. Neither finds it by the first four digits alone: given as
  Portugal's (`postcodeCountry`), those are asked again before any request
  (`input_required`, reason `postcode_incomplete`). No other country the network
  serves has seven-digit postcodes, so seven digits without a country count as
  Portuguese.
- 26-digit label barcodes need no postcode. Both modulo-11 check digits and the
  parcel sequence are validated; the first 12 digits are the public alias used
  for links and lookups.
- The barcode's first 14 digits (brand, shipment, parcel sequence and count), as
  a provider can list them, are asked as the 12-digit form. They carry no check
  digit, so only a sequence from one to the count is read, and detection only
  suggests Mondial Relay for that shape, which many carriers' numbers share.
- Never read the barcode's routing suffix as a postcode: it looks like one, and a
  wrong postcode returns another parcel or nothing.
- The website also finds an 8-digit shipment without a postcode when it is given
  the shop's two-character brand. Its links carry it, as `codeMarque`, or as the first
  two characters of the shop's account in `ens`: marketplaces' notification links have one. Such
  a link stands for the postcode (`trackingUrl`): it is kept with its number and brand alone,
  and the website is asked with the brand and no postcode. The app reads the
  postcode only, so it is asked when one is given beside the link. A link without a
  brand, or beside a longer number, is left out.
- Shipment numbers are reused: an old number can return a later parcel.
- The website echoes the shipment as a JSON number, which drops leading zeroes;
  they are put back before the identity check.
- The postcode and the brand are part of the credential: kept out of logs and fixtures. The
  tracking link carries the postcode as `codePostal` when it is known, and a pasted link gives it.
- Pasted links are read from the French, Belgian, Dutch and international sites. The Belgian
  and Dutch trackers take `numeroExpedition` as the French one does, and the international
  tracker on `mondialrelay.com` takes the shipment as `exp`.
- Status comes from the `SuiviContextuel` headline, then events, then the
  highest reached milestone (its label, then its number). The deciding stage is
  set as `current_stage`, because the status vocabulary has no pickup value and
  the sync would otherwise fall back to "out for delivery".
- From the drop-off on, the headline reads "En transit vers notre agence", up to two days
  before the courier's first scan of the leg and sometimes before the drop-off's scan is listed.
  Over a newest scan that is the drop-off or the label, that scan's stage stays, so the result is
  never a step ahead of every scan. The website's headline can also lag: it still read "Colis pris
  en charge par Mondial Relay" after a hub's scans while the app read the leg to the relay. Over a
  newest scan in transit, a headline that reads the parcel taken in or announced gives way to it. One that still has the
  parcel on its way gives way to a newest scan of its round, its wait at the pickup point, a missed delivery or a search for it. The app's
  `stepHint` is read as the website's headline is, here and below. The headline has no clock
  of its own: the app's `tracingDate` is that of the newest event, and `tracingCode` its kind.
- The history can list the receipt of a request about the parcel ("Nous avons bien pris en charge
  de votre demande, …") and its closing ("votre demande a été clôturée …"). Both are about the
  request, not the parcel: the rows have no stage and leave the status to the scans.
- Mondial Relay's published list of events, "Codes Tracing" in its
  [technical toolbox](https://www.mondialrelay.fr/solutionspro/documentation-technique/boites-a-outils/)
  ([archived copy](https://web.archive.org/web/20240531210008/https://www.mondialrelay.fr/media/52590/events-codes-03-2024.xlsx)),
  settles the French labels no sample shows. Its Spanish and Portuguese are not the website's and are
  left out. A delivery "à confirmer", an inventory and a notification that failed move nothing.
- The headline "Votre colis a été livré à l'enseigne." is the merchant receiving the parcel. A
  return has its own number, addressed to the merchant, and there it is the delivery. On a parcel
  whose own scans started a return ("retour à l'expéditeur") it is the parcel back with its
  sender, so it reads as returned. Until then the return is under way, an exception, through the
  sites it passes and whatever movement the headline names. A scan that hands the parcel to its
  recipient ends the return.
- The app's headline "Livré" is the delivery. It can show an hour before the delivery scan is
  listed, and stays while some parcels get "Colis en route vers le point de livraison" scans days
  after their delivery, so it outranks the newest scan. It does not say who received the parcel:
  over a return the scans started it reads as returned, as the merchant's receipt does.
- A parcel another network delivers abroad leaves its hub with "Colis en route vers le point de livraison"
  and, by the next minute, "Colis livré au destinataire": the hand-over to that network, whose sites and
  delivery follow. The first such scan is a move when a site took the parcel in within the hour before it, and
  the headline "Livré" over it alone gives way to the newest scan.
- On a home delivery the website dates the "Colis en cours de livraison"
  milestone at the scan that sends the parcel "en route vers le point de
  livraison". That scan, and no other at that instant, reads out for delivery;
  on a relay delivery it stays movement. The app's milestones are read the
  same way. The parcel app's review asks the same map (`statusMap`), which
  leaves that scan without a stage: the stored scan does not keep the milestone.
- A scan another network made links to the parcel there (`InformationsPartenaire`): Paack's for some
  home deliveries, Hermes's in Germany. The newest scan's link gives the delivery carrier and its
  number for the parcel, never the postcode it also carries. Hermes collects parcels in Germany for
  other countries too, so there its link names no delivery carrier.
- The website names the delivery country. A delivered parcel takes its delivery
  scan's clock as its delivery time, whichever source answers.
- Website timestamps are offset-less Paris wall-clock. A bare calendar day stays
  a day. The estimate is reduced to a day and dropped once the parcel waits at its
  pickup point, is delivered or is in exception. App timestamps are UTC instants, shown on Paris clocks.
- Neither source has a place field for a scan. A scan at a logistics site names
  it in its wording ("sur notre site logistique de METZ", "sur le site METZ",
  "depuis le site METZ"), and that name, which can start with the site's code ("MI3 - …"),
  becomes the scan's location, without a country. Both sources word scans alike, so a scan keeps one identity whichever
  answers; a scan stored without its site gains it in place. Without a site name the carrier
  writes "… sur notre site logistique de .", read as "… sur notre site logistique.".
- While the parcel waits at a relay or locker, that point becomes the pickup
  point: its name, then its street and town on their own lines. The website
  gives a relay's record (`DetailPointRelais`) on the scans made there, the
  sender's drop-off included, so only a record on the scans since the parcel
  reached its pickup point counts: its arrival there and the locker countdown. The app can give the parcel's delivery point
  (`detail.deliveryPointModel`), whose first address line is its name, as the
  app shows it. A delivered parcel has none, collected there or not. The app's pickup code
  goes once the parcel is delivered or on its way back.
- The locker or relay countdown ("5 jours restants pour retirer le colis …") is
  written once, on the parcel's arrival, and never brought up to date. The last
  day to collect is that scan's day in Paris plus the days it gives.
- InPost Spain's page carries `trackingDetailsStatus` in its props: 404 for an
  unknown number, 409 when it asks the recipient postcode, 200 with
  `trackingDetails`. Its milestones come newest first, each with coded scans
  (`CRE`, `FMD`, `MMD`, `LMD`, `EOL`). The code sets the stage; an unknown code
  falls back to its Spanish label, then to a movement milestone, and the parcel
  to the headline milestone. Scans are UTC instants, shown on Madrid clocks.
  The page names no scan place and gives no estimate.
- Only `FV` numbers are read there. Random 8-digit numbers mostly answer without
  the postcode, so an answer does not single out a parcel; random `FV` numbers
  do not answer.
- Recognition asks that page about `FV` numbers, and `mondial-relay-3` offers
  Mondial Relay for them at low confidence: GLS Italy's and TNT Italy's two
  letters and eight digits take the same characters. A 404 is unknown; a postcode request or a bot
  check is no answer.
- Recognition asks the app about ten digits, for lookups from the countries the network serves:
  the app finds a brand and a shipment without a postcode. Many carriers print ten digits, and a
  busy brand has a parcel under many shipment numbers, so elsewhere an answer would mostly be a
  stranger's parcel; within the network an old one is set aside as for any carrier. For a brand it
  does not know the app lists the shipment under another brand, which is no answer to the number.
  The website is not read, and without the app's account ten digits are only suggested. Eight digits
  need the postcode, and twelve and fourteen are only suggested too.
- Lead: a 26-digit label barcode of a parcel for Spain answers on the same page
  without a postcode, with the same coded scans; others answer 404. Barcodes
  stay on the app and the website.

## Mobile API

The official [consumer Android app](https://play.google.com/store/apps/details?id=com.mondialrelay.mobile)
uses `https://mobile-app-bff.mondialrelay.app/`. Requests carry a shared app
signature: `X-MR-Param1` is a UUID nonce, `X-MR-Param2` the Unix time in
seconds, and `X-MR-API-KEY` is `sha256hex(sha256hex(secret + nonce + time))`.
The secret is compiled into the app and is the same for every install.
`GET /api/parcels-search` accepts `shipmentUid` and `postcode`;
`GET /api/parcels-detail` accepts `shipmentUids` and `parcelType`, and returns
history as `detail.steps[].events[]`. Both also require an account JWT, issued
by an InPost authorization-code sign-in with PKCE (client
`mondialrelay-mobile`). The parcel does not have to belong to that account.

- The access token lasts two hours. The adapter renews it from the account's
  refresh token at `https://account.inpost-group.com/oauth2/token`, once per
  expiry and once more after a 401. The refresh token is not rotated.
- A postcode search returns only the parcel whose recipient postcode matches,
  and an empty list otherwise. A 10-digit UID (brand and shipment) is found
  without a postcode; a 26-digit barcode is rejected with a 400.
- Cloudflare refuses Node's built-in fetch with a 403 page and answers the same
  request over HTTP/1.1 (`node:https`), so the app client uses that transport even
  when the host supplies a fetcher. The browser service and InPost Spain's page are
  still reached through the host's fetcher.

`GET /api/parcel-detail-not-migrated?shipmentUid=…` accepts the app signature
without an account JWT or postcode. The app uses it for non-exported sent
labels. Its summary replies contain shipment identity and delivery metadata,
without tracking events or scan times, so they cannot replace the public
website history. The returned numeric UID combines the brand and the complete
eight-digit shipment number; the brand remains part of the identity.

## Rejected approaches

- Direct HTTP first, browser as fallback: Cloudflare returns a 403 WAF block to
  every non-browser client, from several networks. It never succeeded and only
  burned time.
- Deriving the postcode from the 26-digit barcode: those digits are routing
  data.
- Recognizing numbers through `parcel-detail-not-migrated`: it answers for one
  brand only, and most random 8-digit numbers exist there, about half of them
  with recent activity. Existence there does not show that a number is a
  Mondial Relay parcel.
- Mapping milestone numbers first: they show progress-bar position, not what
  happened.
- Reading timestamps as UTC: the backend is Paris; offsets would be wrong half
  the year.

## Limitations

- Postcodes from countries other than France and Portugal go as typed and are
  untested.
- Scans at a relay or locker have no location: the website names the relay on
  drop-off and collection scans, but the app does not, and one scan would then
  differ by source.
- The app names no other network, so a parcel only the app answers for has no delivery carrier. In
  Germany, Hermes delivers Mondial Relay's parcels under a number of its own, sent to the recipient
  by email ([paketda](https://www.paketda.de/wissen/hermes-zustellpartner.html)).
- A relay's opening hours come from the website alone, with the point, and tell no public holiday.
  The app has its own, whose form no saved reply shows.
- A relay's contacts and coordinates are never read; the
  offline tests assert none reach the result. The app's pickup code is read,
  and so are the recipient's name and postcode on the website.

## Testing

`npm run test:carriers:live -- testing/browserProtectedCarriers.live.test.ts`
runs without a browser service, so it only checks the wrong-number or challenge
error.

`MONDIAL_RELAY_REFRESH_TOKEN=… MONDIAL_RELAY_TRACKING_NUMBER=… MONDIAL_RELAY_POSTCODE=…
npm run test:carriers:live -- carriers/mondial-relay/adapter.live.test.ts`
tracks a private parcel through the app alone, and
`MONDIAL_RELAY_INPOST_SPAIN_NUMBER=…` an InPost Spain number through its page. A refresh token comes from an
InPost sign-in with PKCE at `https://account.inpost-group.com/oauth2/authorize`,
redirecting to `https://account.inpost-group.com/callback`.
