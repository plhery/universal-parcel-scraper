# EWE Group

EWE Group is a Sydney logistics company that delivers e-commerce parcels across Australia from
its own warehouses, for marketplaces such as SHEIN, eBay, Amazon and Temu. eMetro is its
delivery arm. It also ships parcels to China for forwarders in Australia, Germany and the United
States. Tracked through the lookup its tracking page makes.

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
  number asked, as the consignment or one of its articles. An order to China, `EWED` and twelve
  digits, is the exception: it is answered with the consignment it left under, `DPL…MI`.

## Notes

- Scans are wall clocks to the minute with no zone, and EWE's sites are in more than one time
  zone, so they stay `local_time`.
- The lookup lists eMetro's scans newest first and relayed ones oldest first;
  the adapter orders both by clock.
- Scans carry no code. eMetro's are staged by their wording, and relayed ones by their opening
  words, since they name the depot or warehouse. "Fully Complete", eMetro closing the
  consignment after the delivery, moves nothing.
- A parcel to China carries the scans of the courier that delivers it there. Their names, phones and
  courtesies are cut from the scan by the FlowLink reader's [`flowlinkText`](../jdxexpress/flowlink.ts); the
  courier of the round, who signed and the station that holds the parcel are result fields. The row
  naming the courier (国内转运公司) gives `delivery_carrier` and `delivery_tracking_number` when that
  courier's rules know the number.
- The status map also keeps the codes of EWE's delivery system, which
  [HOMEXPRESS](../homexpress/README.md)'s tracker returns.
- The out-for-delivery scan names the driver, who is the result's courier; the scan drops the name, and
  phone numbers. `Destination`, the recipient's suburb, is kept. The sender's suburb, the article numbers
  and their count are not.

## Limitations

- No delivery estimate, weight or service name.
- EWE's second tracker, trace.ewe.com.au, has suburbs and offsets for the delivery system's
  parcels. It asks for the recipient's last name, so the adapter does not read it.

## Numbers

EWED and twelve digits is an order to China: the prefix is EWE's own, and rule `ewe-1` claims it. The
other layouts name no carrier, so no rule claims them: AMZ and ten digits for an Amazon parcel, EMC
and eleven digits, an older E, nine digits and E, and the forwarders' own numbers for their parcels
to China. HOMEXPRESS runs the same tracking software.

## Links

`ewe.com.au/pages/tracking-order` with `cno` opens one parcel; the page reads the number only
when the address also has a fragment, which its own result links add. The older
`ewe.com.au/html/track.html` took the same `cno`. The second tracker at `trace.ewe.com.au`
opens one parcel with `no`.

## Testing

`npm run test:carriers:live -- carriers/ewe`, with `EWE_TRACKING_NUMBER` and optionally `EWE_EMETRO_NUMBER` and `EWE_UNKNOWN_NUMBER` set outside the
repository.
