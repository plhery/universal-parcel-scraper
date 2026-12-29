# GLS Hungary

GLS Hungary is the GLS group's network in Hungary. It tracks its national parcel numbers, 10
digits or 11 written with a leading zero, and GLS's international parcels that pass through
Hungary, through the group's tracking service under Hungary's own path.

## How it works

1. `direct`: the anonymous `rstt029` overview at
   `https://gls-group.eu/app/service/open/rest/HU/en/rstt029`, the request GLS Hungary's
   tracking page makes, then the scans GLS Online, GLS Hungary's own tracker, lists at
   `https://online.gls-hungary.com/tt_page.php?tt_value=<number>`. An overview request that fails
   to reach GLS, or hangs, is sent once more within the lookup budget.

- GLS Hungary's national numbers exist only under the Hungarian path: the group path that
  [gls-de](../gls-de/README.md) and [gls-ch](../gls-ch/README.md) ask answers them with `E000`.
  That is why Hungary has an adapter of its own while Austria's numbers go through gls-de.
- The reply must hold exactly one row whose `tuNo` is the whole requested number. Its progress
  bar is read by gls-ch's parser, so the status codes and their stages are the group's.
- The overview has no scans: the group's page shows them only with the delivery postcode. GLS
  Online lists them for the bare number, each with its wall clock, read in the network's zone,
  GLS's two-digit status code and the depot's town or the hub's country. The codes are the same
  in every national network and stage the scans; the parcel's status stays the overview's, but
  for a collection GLS calls off after the delivery scan (heading CANCELED), which is a later
  pickup order's and leaves the parcel delivered. The
  page's heading must name the whole requested number, which it gives an 11-digit number as its
  10 digits after the zero.
- GLS Online's last row gives the weight the hub took. Of its info column two things are read:
  the window of the round (`04`), as the expected delivery while that round is the newest scan
  and on the clock of the country the parcel reached, and the locker or ParcelShop the parcel
  was left at, with its address and place on the map. Such a scan is placed in the point's town:
  the depot beside it is the one that serves the point. The point's week is its opening hours while
  the parcel waits: rows of a weekday, in the network's language and in no fixed order, and its
  hours. A row left blank does not say the point is closed, so that day stays unknown. The column also holds the sender's MyGLS
  account and hub lanes, which are left out.
- A locker drop (`97`) before GLS moved the parcel is the sender handing it over, read as the
  acceptance; after, it is GLS's locker for the recipient, ready for pickup, as is the driver's
  delivery to a parcel locker (`54`) after the round began. A collection label
  (`84`, `85`), a collection's driver finding nothing to take (`87`) and the driver choosing
  another delivery (`58`) keep the stage before them.
- A wrong or incomplete address (`18`, `20`) is a failed delivery after a round. Without one the parcel is held
  at the depot, a problem rather than an attempt.
- The codes no scan has shown read by GLS's own list, the "GLS Status Codes" of the
  [MyGLS API](https://api.mygls.hu/docs/MyGLS_API.pdf). A code the scans use otherwise follows the scans, as `58`.
- When GLS Online fails, shows its search form for a number it does not know, as for a parcel
  only the group's service tracks, or returns another page, the answer is the overview's status
  alone, marked `summary_only`, which a fuller history from an enabled universal provider
  replaces. The status leaves out the page's pointer to the scans it lists below it. A status
  code the parser does not know is indeterminate, not a missing parcel.
- Only GLS's own `E000` and `E206` on an HTTP 404 are not found. Any other 404, and a 200 with no
  row, leave the answer open.
- The lookup lives in `national.ts` and GLS Online's reader in `online.ts`, set to Hungary here:
  [GLS Czech Republic](../gls-cz/README.md), [GLS Slovakia](../gls-sk/README.md),
  [GLS Slovenia](../gls-si/README.md) and [GLS Romania](../gls-ro/README.md), whose national
  numbers also exist only under their own paths and on their own GLS Online, run the same one.
- Links to `gls-group.com/HU/` or `gls-group.eu/HU/` name this carrier, whatever the number,
  since that page tracks the same parcels as the adapter.

## Detection and recognition

GLS Hungary numbers its national parcels in ten digits from 33 and 34, as the archived
parcels in [numbers.json](numbers.json) show, and from 30, as a parcel GLS Hungary's tracker
answered for a reader shows. Other carriers'
numbers fill that range too, DHL Express's and Relais Colis's among them, and GLS Hungary
knows another parcel under some of them. So recognition asks GLS Hungary about such a number
beside the others when the lookup comes from Hungary, where those ten digits are GLS's, and
otherwise, or without a country, only once every other candidate has missed it.
The overview dates a parcel only by the day GLS first had its data, which stays the same from
pre-advice to delivery. Recognition gives that day as the answer's local clock, so a consumer
sets aside a parcel quiet for two months or more rather than file another carrier's number
under it. A parcel announced and not yet handed to GLS is known by that day too, since GLS answers
a number it does not hold with its 404.

## Limitations

- No delivery estimate before the parcel is out on its round: the group's detail request needs
  the recipient's postcode, which this carrier does not ask for.
- GLS Online answers only the network's own numbers: an international parcel that passes
  through Hungary gets the overview's status alone.
- Ten digits outside 30, 33 and 34, and eleven digits, offer no rule: they overlap other
  carriers' numeric formats and nothing in them points to GLS Hungary, so such a parcel is
  reached by link, name or the carrier picker.

## Testing

`npm run test:carriers:live -- carriers/gls-hu`
