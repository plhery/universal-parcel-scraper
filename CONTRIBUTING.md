# Contributing

Carriers change their sites, so most contributions are small: an adapter that stopped
working, a status nobody had seen, a number format detection missed. All of them are welcome,
and so are new carriers.

## Setup

Use Node.js 24 or newer.

```sh
npm ci
npm test
```

While you work, this runs the checks your change touches, the nearest first:

```sh
npm run check              # generated files, types, tests, lint
npm run check -- --near    # without the tests that only load what you changed among much else
npm run check -- --list    # says what is left to run
```

It leaves out what passed on your machine with the same files, imports, packages and settings, in this
worktree or another ([inputs.mjs](scripts/checks/inputs.mjs) says how it tells). The first run finds nothing
of the kind and checks everything. `npm run lint` leaves files out the same way; `npm test` never does. What
they know stands in `.git/checks/`, which can be deleted at any time.

Before pushing, run what CI runs:

```sh
npm run generate         # catalog, registry, coverage tables, README counts and pictures
npm run lint -- --all    # every file, also those that were clean before
npm run typecheck
npm test
npm run test:scripts
npm run test:generated   # fails when a generated file is stale
npm run build
npm run test:package     # packs the tarball, installs it and imports every entry point
```

`npm test` runs at most four test files at once, so several checkouts can test side by side.
`--maxWorkers` changes it for one run. `npm run test:scripts` runs eight, which mostly wait.

Test files share the modules their worker has loaded, since many of them load every adapter. A test
therefore leaves things as it found them: `testing/worker/setup.ts` puts back timers, spies and stubbed
globals after each file, and fails a file that leaves another global, environment variable or process
listener changed. A file that calls `vi.mock`, `vi.doMock` or `vi.resetModules` gets a process to itself:
[alone.ts](testing/worker/alone.ts) finds it by those calls, so write them in the test file and not in a
helper, which `testing/worker/setup.test.ts` checks. One that compiles the sources gets one too, for the
memory that takes. What a module keeps for the whole process, such as a
shop's domain or a session, also stays for the next file: a test that counts requests takes a host or a
name no other test file uses.

Node loads the sources of a test itself, each carrier's when it is first asked for, as in the built package
([native.mjs](testing/worker/native.mjs)). It strips the types and compiles nothing, so the sources have no
`enum` and no `namespace`. A test file that calls `vi.resetModules`, or spies on what another module exports,
takes vitest's own loader, which is slower.

## Fix a carrier

Start with the carrier's README in `carriers/<id>/`. It says how the site is read and which
choices were deliberate. Then reproduce the problem offline: add or adjust a fixture,
make the parser test fail, and fix it.

Live tests contact the carrier, so run them only when you mean to:

```sh
npm run test:carriers:live -- carriers/<id>
```

They read private inputs from environment variables or ignored files. Do not turn a blocked
or inconclusive response into a passing test.

The offline tests also watch which values of a recorded JSON or XML reply the code looks at. One that
nothing looks at fails the run: read it into the result, or name its path in
`carriers/<id>/unread.json` with the reason it is left out, `*` standing for any part of a path. Carriers
that share a reader share its reasons, in `<reader>.unread.json` beside it.

```sh
npm run unread -- <id>
```

lists them, and the words of a page that nothing reads, which only a person can judge.
`testing/unread/baseline.json` holds the paths of carriers nobody has gone through yet. A carrier's own
file replaces its entry there, and `npm run unread -- --baseline [<id>]` writes the entries anew.

A daily canary run looks up wrong numbers through every public adapter and provider, and on
Mondays also opens the search pages at phone size and requests every help page. Its issue, a good
place to find work, is open while a check needs a look: it failed three days running, or two Mondays
running, on a page that answers, or its carrier has not answered for two weeks. It lists every
failing check with the day it started. A help link counts as broken when a plain request and a
browser both find it dead or sent to another site; one behind a bot wall is asked about after two
failed Mondays in a row. The Mondays' look at the carriers' front doors also reads the start of a
page: a server's error page or a stranger's page on a lapsed domain fails, whatever its HTTP status.

Mondays also open each tracking page in each language of `portal.languages`, and once a month
[carrier-phone-links.yml](.github/workflows/carrier-phone-links.yml) opens one tracking page of each
carrier at phone size, at night and without a second try. The issue lists what fails there, and
nothing more: no comment, and the run stays green.

The issue is the list of what is left to do; the run's colour says whether something calls for
someone today. It is red the day a check starts to need a look, again when a check has waited a week
for one, and whenever a job broke. It is green while the issue's checks were all asked about in the
last week, and then its summary names them. Two lists keep known failures out of both:

- [canary-quarantine.json](scripts/canary-quarantine.json): the check fails on the carrier's side
  for a known reason, such as a CAPTCHA before every lookup. Give the reason. It still runs, and
  the issue says when it passes again.
- [canary-region.json](scripts/canary-region.json): the page gives GitHub's runners no answer but
  answers from Europe or from the carrier's country. It never counts as down for two weeks, while
  a change on a page that answers still asks for a look.

Every run says how many checks are open and how many the lists set aside. Its last line says what
failed in it: no answer from the site, another answer than expected, or our own test refusing what
our code read, by name; those tests are the ones to correct first. On the day `lookAgain`
names in canary-quarantine.json the canary asks for both lists to be gone through: take off what
passes, see whether the other reasons still hold, and set the next day, a month on.

## Add a carrier

```sh
npm run carrier:new -- --id example --name "Example" --color "#0055a4" --canary-url https://example.com/
```

The script writes the folder. `--color` is the main colour of the carrier's logo or site: the
apps paint the carrier's parcels with it, and the grey is kept for the unknown carrier. From there:

1. Fill `carrier.json`: the portal facts, the tracking links and the detection rules.
   `portal.searchUrl` is the page, with no number in it, where someone on a phone types a
   tracking number. Open it at phone size before you set it: some trackers only show their
   field on a desktop, and a field that shows only after a tap needs its controls in
   `searchFieldReveals` ([trackingSearchPages.ts](testing/trackingSearchPages.ts)) for the
   weekly check. `portal.postcodeUrl` is `portal.url` with the delivery postcode at
   `{postcode}`, for a carrier that takes one and whose page fills it in from the link: the
   apps link it when the parcel has a postcode the carrier did not refuse. It may stand on
   another host than `portal.url` when the carrier's own links, which `links` reads, do.
   `portal.languages` gives the parts of these addresses that name the page's language, as
   `/en/tracking/` and `/fr/suivi/`, so a reader gets the page in theirs: enter a language
   once you have opened the page with a number in it and read its words, and keep out one
   whose page is another country's. When no page takes a number from its address, `portal.url`
   is the search page: without it the parcel's owner gets no link to the carrier.
   `portal.urlForms`
   lists the numbers that `portal.url` does not open as they are kept, in capitals without
   separators: the page wants their hyphens back, or another page knows them. The apps build
   links from this data, so keep such a rule out of the code. `portal.helpUrl`
   is the carrier's own help or contact page for someone receiving a parcel, which the parcel's page links once it stops moving: leave it out
   rather than link a shipper's contact form, a tracking page or another site. Like the
   tracking links, it may use plain HTTP only for a carrier that
   [plain-http-front-doors.mjs](scripts/plain-http-front-doors.mjs) lists.
   `npm run test:help-pages -- -t <id>` checks it as the weekly run does.
2. Add public or synthetic sample numbers to `numbers.json`.
3. Implement retrieval and a pure parser. The existing carrier folders show the adapter
   contract.
4. Record the status codes and wordings you saw in `statuses.json`. A `status.ts` that
   declares a `statusMap`, with the codes it leaves unmapped on purpose, is registered in
   [statusMaps.ts](core/catalog/statusMaps.ts).
5. Add fixtures with offline tests: a public sample's reply or a synthetic one.
6. Write the README.
7. Add a case for the tracking link to `testing/trackingLinkCases.ts`, with the address the
   page ends on and wording only the carrier's tracker shows, both read from the rendered
   page. A link no case can open gets its reason in `uncheckedTrackingLinks` instead.
   `npm run test:tracking-links -- -t <id>` opens it, and `npm run test:page-links -- -t <id>`
   opens it at phone size and in each language of `portal.languages`, with the help page. A link
   that is the search page needs no case.
8. Run `npm run generate` to rebuild the catalog and the registry.
9. Run the full suite once. Only it catches a missing `trackingLinkCases.ts` entry, or a carrier
   with no public number missing its synthetic one in `UNSAMPLED` in `testing/adapterContextSuite.ts`.

Every adapter follows these rules:

- It passes the caller's signal and budget into every request and takes its User-Agent from
  the environment, unless its carrier only answers a browser. `testing/adapterContextSuite.ts`
  and `testing/adapterContextSource.test.ts` check both for every registered adapter.
- A number the carrier does not issue is an `InvalidInputError`.
- It declares recognition only when a cheap anonymous HTTP lookup can positively tell a known
  parcel from an unknown one. When its rules offer numbers that lookup cannot bind as a whole,
  `tracking.recognition.pattern` names the ones it can. `tracking.recognition.rank` orders the
  carriers asked about one number, highest first, and no two carriers share one: when yours
  collides, `npm run generate` names the free ranks nearby.
- Its carriers set `tracking.browser` when a lookup can open a browser through the environment's
  `trawl` or `browserExecutablePath`, or a remote one. `testing/adapterBrowserSource.test.ts`
  reads that from the adapter's code, and checks that exactly those carriers list a browser
  step: `trawl` for the browser service, `browser` for a Chromium, or DPD's `page`.

[CORPUS.md](CORPUS.md) describes the sample numbers and status records, and
[ARCHITECTURE.md](ARCHITECTURE.md) the rest of what an adapter lives by.

## Pull requests

The checks on a first pull request wait until a maintainer approves them. Run the commands
under [Setup](#setup) in the meantime.

`main` moves several times a day, so generated files conflict on most rebases. Take main's
side for `generated/`, `data/catalog.json`, `data/coverage-summary.json`,
`data/detection-golden.json`, `docs/assets/` and the README's counts, then run
`npm run generate` and `npm run generate:golden` again instead of merging them by hand.

Leave the version alone; it is raised after the merge. [Peek](https://github.com/plhery/peek-delivery-tracker),
the app built on this package, needs a database migration for a release that adds a carrier
id or input. The maintainers write it when they merge, so a carrier needs no pull request there.

By sending a contribution, you license it under the [PolyForm Noncommercial License 1.0.0](LICENSE)
like the rest of the code, or under [AGPL-3.0-only](LICENSES/AGPL-3.0.txt) for the catalog and
pattern files [NOTICE](NOTICE) lists, and you grant Paul-Louis Hery a perpetual, worldwide,
non-exclusive, royalty-free, irrevocable licence to use, copy, modify and distribute it, and to
license it to others under other terms, commercial ones included. You keep your copyright. Send
only work you have the right to license this way.

## Public and private data

This repository is public. What a public page shows can go in, cited by that page's URL: a
number, its postcode, a tracking link, the carrier's reply.

You can post one of your own parcels in an issue, with its postcode, if you are happy for it
to be public. It then counts as a public sample cited by the issue, and the carrier's reply,
which may show your name or town, can become a test fixture. If you would rather keep it
private, say so in the issue and a maintainer will arrange another way to send it.

Numbers, postcodes, links and recipient details from a deployment stay out of Git and issues,
and so do credentials.

## Docs

Keep carrier READMEs short: scope, retrieval, the reasons for non-obvious choices, limits and
how to run the live test. Catalog facts belong in the JSON files, measured results in
[the benchmark](benchmark/README.md) and the evidence provider order follows in
[providers/COVERAGE.md](providers/COVERAGE.md).

`npm run generate` writes the README's counts and its pictures in `docs/assets/`. Only
`how-it-works.svg` and `pip.svg` are drawn by hand.

## Versions and releases

The public entry points, result shape, carrier ids, provider names and published data schemas
follow semver. The `/app` entry point is exempt. Fixes are patches. Additive carriers, fields
and exports are minor releases. Removals, renames and changes to the stage vocabulary are
major releases. Version 0.x is the initial API line: until 1.0.0 a removal or rename raises
the minor version, so consumers should pin exact versions.

npm has two channels, and `.github/workflows/release.yml` publishes both as the package's npm
trusted publisher.

- A push to `main` that changes the files a consumer installs is published as `X.Y.Z-main.N`
  under the `next` tag, where `N` is the commit count; any other push publishes nothing. Pushes
  publish one at a time, and a push still waiting gives way to a newer one, which contains it. A
  green run has published its own commit only, or says in its summary why it published nothing.
- Dispatching the workflow with the version in `package.json` builds the package and the
  container images, tags the commit and creates a GitHub release. Publishing that version to
  npm under `latest` is opt-in.

Both wait for the CI and secret scanning workflows to pass on the same commit, and publish nothing
when either fails. A dispatch on a commit they have not run on fails until they are dispatched on
it. After rerunning a failed run of either, rerun the release run's failed jobs.

Raise `package.json` and `package-lock.json` together. `npm run build` writes that version
into the source OpenAPI document and its packaged copy. The `npm version` hook rebuilds
after assigning the final version, including prereleases.

The TRAWL image is published with its upstream and patch source archives, under its AGPL
license.
