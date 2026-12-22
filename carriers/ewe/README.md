# EWE Group

EWE Group is a Sydney logistics company that delivers e-commerce parcels across Australia from
its own warehouses, for marketplaces such as SHEIN, eBay, Amazon and Temu. eMetro is its
delivery arm. Tracked through the lookup its tracking page makes.

## How it works

1. `direct`: one `GET https://www.epintl.com.au/oms/api/tracking/emetro/{number}`, the lookup the
   tracking page on www.ewe.com.au makes. It needs no cookie, token, key or browser. It knows
   eMetro's consignments, and relays the scans of EWE's delivery system for its other parcels,
   such as Amazon-channel ones.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more within the
   budget. The first try gets half of the budget.

- An unknown number is answered with HTTP 200, no scans and a status saying the lookup couldn't
  find the number, which is not found.
- A 429 is a rate limit, a 403 or a bot check a challenge, and a redirect or a 404 a moved route.
- The lookup also finds a consignment by one of its article numbers. Its reply must name the
  number asked, as the consignment or one of its articles.
- No recognition: no rule claims EWE's numbers.

## Notes

- Scans are wall clocks to the minute with no zone, and EWE's sites are in more than one time
  zone, so they stay `local_time`.
- The lookup lists eMetro's scans newest first and relayed ones oldest first;
  the adapter orders both by clock.
- Scans carry no code. eMetro's are staged by their wording, and relayed ones by their opening
  words, since they name the depot or warehouse. "Fully Complete", eMetro closing the
  consignment after the delivery, moves nothing.
- The status map also keeps the codes of EWE's delivery system, which
  [HOMEXPRESS](../homexpress/README.md)'s tracker returns.
- The out-for-delivery scan names the driver, whose name is dropped, as are phone numbers. The
  sender's and recipient's suburbs, the article numbers and their count are not kept.

## Limitations

- No delivery estimate, weight or service name.
- EWE's second tracker, trace.ewe.com.au, has suburbs and offsets for the delivery system's
  parcels. It asks for the recipient's last name, so the adapter does not read it.

## Numbers

Archived lookups on EWE's trackers show three layouts, each with a single number: AMZ and ten
digits for an Amazon parcel, EMC and eleven digits, and an older E, nine digits and E. Neither
prefix names EWE and HOMEXPRESS runs the same tracking software, so no rule claims them and
detection does not offer EWE.

## Links

`ewe.com.au/pages/tracking-order` with `cno` opens one parcel; the page reads the number only
when the address also has a fragment, which its own result links add. The older
`ewe.com.au/html/track.html` took the same `cno`. The second tracker at `trace.ewe.com.au`
opens one parcel with `no`.

## Testing

`npm run test:carriers:live -- carriers/ewe`, with `EWE_TRACKING_NUMBER` and optionally `EWE_EMETRO_NUMBER` and `EWE_UNKNOWN_NUMBER` set outside the
repository.
