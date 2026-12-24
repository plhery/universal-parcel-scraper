# Palletways

Palletways is a pallet network of independent hauliers around central hubs, in the United
Kingdom and across Europe. Tracked through its tracking page, from the tracking ID alone.

## How it works

1. `direct`: one `GET https://track2.palletways.com/index.php?dc_syscon={id}`, the page the
   [tracking page](https://track2.palletways.com/)'s search form opens. It needs no cookie,
   token, key or browser.

- The page shows the tracking ID, the status, the shipper's consignment number, the pallets and
  their weight, the kind of job, and the journey newest first: each scan's wording, its depot or
  hub, and its time with the offset the page states, which the adapter keeps.
- The page counts only when its tracking ID is the whole ID asked. Another ID, or several
  consignments, is inconclusive.
- An unknown ID gets the "Consignment not found" notice with HTTP 200, which is not found. The
  notice does not repeat the ID. Bot checks are challenges; a redirect, a 404 or a 410 is a moved
  route, as the old status lookup `tt_basic.php` now redirects to this page.

## Notes

- Without a language chosen the page is in English. The status and the scans are staged by
  Palletways' map, else the shared wording rules; a status neither stages takes the newest
  scan's stage. A "Third Party" job, collected from someone else for whoever booked it, has a
  delivery job's journey behind its collection. Another kind of job is left without stages.
- The weight after the pallet count is the whole consignment's, not each pallet's: two-pallet
  replies weigh more than the network's heaviest single pallet.
- The booked delivery reads "Today" or the like, on a clock the page does not state, so it is not
  kept as the expected delivery.
- The shipper's consignment number, the pallet count and the delivering depot's phone are not
  kept.

## Limitations

- The page's full details need the delivery postcode, which the catalog does not ask for
  Palletways, so the adapter does not read them.

## Numbers

Palletways' tracking page and its replies to customers ask for the 11-digit consignment ID.
Reviews quote such IDs, usually after the shipper's own reference. The IDs count up through one
range for every country, so a low-confidence rule suggests Palletways for eleven digits from 6004
to 6009, where no other carrier's samples fall. Other carriers print eleven bare digits too, so
recognition asks Palletways first in the countries it serves and last elsewhere. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The search form opens `https://track2.palletways.com/index.php?dc_syscon={id}`, one consignment's page,
and the catalog links it. A pasted link is read for its consignment ID.

## Testing

`npm run test:carriers:live -- carriers/palletways`, with `PALLETWAYS_TRACKING_NUMBER` and
optionally `PALLETWAYS_UNKNOWN_NUMBER` set outside the repository.
