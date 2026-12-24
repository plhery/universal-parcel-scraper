# Veøy

Veøy shipments are tracked on its page in SmartSys Track and Trace.

Veøy is one of Norway's largest privately owned transport companies, based in Åndalsnes, with
offices across Norway and the group companies Veøy Møre, Tangvik and Veøy Buss. It carries goods by
road and rail, among them medicines, temperature-controlled goods, part loads and general cargo,
fish and long, wide and heavy loads, and offers warehousing.

## Numbers

No public page shows a Veøy number, so there is no rule.

## How it works

The tracker is Veøy's page in SmartSys Track and Trace, an OutSystems app that takes the tenant as
`TenantGUID` and the number as `SearchFor`. The adapter calls the page's actions in its order, with
OutSystems' anonymous visitor token and the cookies the first action sets, without an account or a
browser: Veøy's tenant from its GUID, the switch to that tenant, the search block's data action with
the number, then the events block's data action with the consignment the search found. A lookup that
fails to reach the tracker or hangs gets one more try.

- A consignment `Id` of 0, OutSystems' empty record, is a number the tracker does not hold: not found.
  The page words it "Ingen treff".
- A consignment without events has no history yet.
- A consignment whose numbers and package numbers do not include the one asked, or an error the app
  raises, is inconclusive. HTTP 429 is a rate limit; a redirect or a missing route an unavailable
  tracker; another HTTP 403 a block.

## Notes

- The freight order's status code, from the app's FreightOrderStatus list, sets the stage, as the
  page shows it over the events; partly delivered names no stage. An event whose type carries a name
  from the app's TypeOfEvent list is staged by it, and other events by the shared wording rules.
- OutSystems sends an instant with its zone, given on Oslo's clock; a time without a zone is kept as
  a wall clock, as the page's runtime reads it.
- The consignor becomes the sender, the delivery party and its address the recipient's, and a
  delivery's `SignedBy` who took the consignment. The consignment's `ETA` is only named in
  `unread_estimates`.
- An event's free text, signature, map point and package number, the pickup address and the parties'
  contacts stay out of the result. The text stands in only for an event without a title.
- The request names the app's build and each action's API version from the page's scripts. The app
  answers an older build; an action whose API version changed answers nothing and says so. SmartSys
  rebuilds the app now and then, so the adapter then reads the versions from the page's two block
  scripts and starts the lookup over once, and keeps them. Versions the app still refuses are a
  changed app, never a missing shipment.
- No public number is known, so the found replies are synthetic, in the layout the page's scripts
  read, and no rule offers Veøy. Veøy Møre has its own tracker, served only over plain HTTP.

## Links

The site's Sporing av gods button for Veøy opens the SmartSys page; the catalog adds the number as
`SearchFor`, which the page searches on load.

## Testing

Set `VEOY_TRACKING_NUMBER` outside the repository for a found consignment and run
`npm run test:carriers:live -- carriers/veoy`. The not-found check asks an invented number, or
`VEOY_UNKNOWN_NUMBER` when set.
