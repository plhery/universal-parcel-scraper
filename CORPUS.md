# Corpus

Two kinds of evidence sit in every carrier folder: the numbers detection is tested on and the
statuses the stage mapping is built from. Both are data, checked in next to the code that
reads them.

## Tracking numbers

`numbers.json` records sample numbers, where each one comes from and what detection should
answer for it. A sample is either public, with its source, or synthetic, with how it was
derived. [numbers.schema.json](core/testing/numbers.schema.json) defines the record.

Carriers number their waybills in sequence, so a made-up number low in a range can be someone's
parcel. A synthetic number fails a check digit detection does not require, uses a postcode or
range the carrier never issues, or puts its serial far beyond the range in use. Never look one
up to check.

Source access distinguishes a retrieved page from an indexed excerpt; `dateKind` says
whether a source date belongs to a publication, comment or carrier reply. Optional context
keeps the reported service, identifier role and evidence assessment separate from `expect`.
Candidates are public reports, not confirmation of issuance or current trackability. A
`confirmed` number is one the carrier's own tracking knew. Scope reviews, uncertain
attribution and auxiliary references require `quarantine: true` and never act as positive
oracles. Keep their inputs intact, including spaces, case and leading zeroes.

Quarantine means unresolved evidence, not a claim that a number is fake. It is for a number
whose carrier or role is in doubt. A report that names its carrier stays out of quarantine
even when detection does not know the shape: `expect` records that gap, and the gap is what
to fix. The country suffix of a checksum-valid S10 number names the postal operator that
issued it, which is attribution enough for a report of one; the delivery carrier can differ.
A documentation placeholder whose check digit fails is a negative. Matching official history
resolves a quarantined record; an absent result can reflect expired records.

Every quarantined record names its reason in `context.assessment`:

- `scope_review`: a real number of a service or network the folder's carrier may not cover.
- `review`: the source does not establish the carrier or what the identifier is.
- `quarantine`: the carrier or the source disputes the number.
- `auxiliary`: a related reference that is not a tracking number.

A record that nothing could settle is removed, not kept in quarantine.

Relationships link a child to its master, a return to its outward shipment or a pickup
booking to its parcel. Each cites its own evidence and targets another record in the same
carrier corpus. A shared prefix or appended counter does not establish a relationship.

A numeric shape that several carriers share only suggests a carrier. A distinctive family
can identify one. Checksums filter or prioritize candidates; they do not establish network
ownership or shipment existence. The corpus tests reject collisions nobody declared in
[collisions.json](core/detection/collisions.json) and make sure every detection rule has an
example.

A record whose own carrier detection does not offer is a gap, and
[gaps.json](core/detection/gaps.json) has to declare it. `by_design` and `collision` say why
the gap stays; `open` ones are the worklist.

A collision or gap declaration that no record needs any more fails the sweep, so both lists
only hold what is still true.

When a new rule makes detection offer a carrier for numbers other carriers take,
`npm run generate:expectations -- <carrier-id>` rewrites what that carrier alone explains: records
whose answer only gained it as a candidate, collision declarations whose overlap only gained it,
and its gaps that no record needs. A grown declaration keeps its reason and adds a `TODO:` sentence
asking why the carrier takes that shape; the sweep fails until someone writes it. The script lists
those reasons with every other change it leaves to settle by hand.
Run it after `npm run generate`, since detection reads the generated catalog.

```sh
npm test -- core/testing/detectionSweep
```

That run checks the corpus against its golden replay. After a deliberate change,
`npm run generate:golden` rewrites [detection-golden.json](data/detection-golden.json); `npm run generate`
does not, so the sweep keeps catching changes nobody meant.
The app replays that file and also [checksum-vectors.json](data/checksum-vectors.json), synthetic
inputs for every checksum validator that `node scripts/checksum-vectors.mjs` rewrites.

## Statuses

`statuses.json` records the status codes and wordings seen from a carrier. Each entry names
the stage it means and says how that was confirmed, by a live reply or the carrier's own
documentation for instance. A note explains the entries that are not obvious.

A carrier that words a scan only in another language than English can give the entry an
`english` the adapter shows instead. It comes from evidence, such as the carrier's own English
page or another tenant of the same platform, which the note names. The map still stages the
scan by the carrier's wording, and answers the English too.

An entry can also name a `template` of [data/scan-templates.json](data/scan-templates.json): a
common scan, such as an arrival at a sorting center, with its text in every language the app
shows, so a reader of another language reads it in theirs. The template says what the carrier's
wording says, no more: a wording that adds a fact, such as where it was left, takes a template
that says it too, or none. A template with a stage goes on entries of that stage. One without is a
notice, such as "The recipient has been notified" or "Delivery scheduled", which moves the parcel
nowhere by itself: it goes on entries of any stage, or of none. The entry needs its `language`. It
keys the template by its wording, and by its code too where the same wording has another template
under another code; one with a placeholder by the words around it, and one without a wording by its
code. The same words then take that template with every other carrier, unless the entries that hold
them differ in template or stage, or the wording is one word that a single carrier's entry
templates, or can mean either of two things, as "Arrival" and "Payment required" can. When a
carrier publishes a scan in several languages, each translation is an entry with the same
template. `scanTemplate()` in the app entry names a scan's template, and given the scan's stage, one
that says that step: none that has a parcel received or moving while it is only announced, and the
sender's round, wait or delivery on the way back. For a scan whose carrier nobody knows, it takes
`null` and tells only the wordings no carrier's entry means another step by. Where a parser gives the same words another stage,
as iMile's receipt at a depot when it is the first scan, `templateAt` names the template by that stage;
an entry whose carrier alone means something else by common words, as Stone3PL's ship by "Departed", takes `"own": true`
beside its template, which then says nothing of what the others share, and holds for each of that carrier's codes with
the words unless another entry gives a code its own;
`node scripts/generate-scan-templates.mjs` checks the entries and indexes them.

Some adapter tests replay these entries against the carrier's status map. Wording no carrier
map covers falls to the shared classifier in [core/status](core/status/wording.ts), which
has its own tests against audited histories.

## Public and private data

A public sample brings what its source shows: a postcode it embeds, as a USPS 420 routing
barcode or a Russian Post domestic number does, a postcode or tracking link published with it,
an opaque page key a search engine indexes, and the carrier's reply, which a provider or parser
fixture can replay. Its source is the page that gives them, such as a forum post, a review,
public code, an archived tracking link, a tracking page a search engine indexes, any other page
that can be scraped publicly, or an issue in which a reporter posts their own parcel.
A public number may be looked up live with the postcode posted beside it, even when the reply
shows that person's delivery.

Private live-test numbers, production numbers among them, anything from a private lookup or a
deployment, and access credentials stay out.
