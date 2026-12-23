# LM Parcel

The native adapter uses the public search page's anonymous summary POST and details GET. The
single search result must echo the whole requested reference, and every detail row must name the
same waybill. The summary's scan must be one of them; the search can write its clock to the
millisecond while the history keeps it to the second, so they match by the second. Only the bound
empty search signature establishes absence. Partner barcodes keep
their issuer's detection and can propose a separate confirmation lookup. Ship24 names the carrier
Liumai Express, the pinyin of 六脉速运, so that name is an alias.

The numeric scan values encode facility wall digits through the China clock. The parser reads
those digits with each row's stated offset, then orders known instants. A row in China that
states none is on China's clock, as rows with the same code that state it show. Other missing
offsets stay local and preserve source order. Facility processing and local-courier handoff are transit;
assigning a last-mile reference is an administrative notice. The clearance agent's receipt is
customs, except after the clearance is complete, where the agent takes the parcel to hand it on and
the scan keeps the stage before it. The local courier's rows carry that courier's own words, so
the shared wording rules read the ones the map doesn't know. A scan's words keep what they say of
who took the parcel and where it was left ("Position: …"), without links or coordinates, and its
place keeps its postcode. The staff member's name and the row's own postcode field are not read.
There is no ETA in the observed reply.

Retrieval uses the caller's transport and budget, with one network-only retry. Refusals, rate
limits and malformed replies remain distinct, so enabled universal providers can still help.

Recognition asks the search alone, with its whole budget and no retry: the search and the details
together take two to three seconds on a cold connection, more than half of recognition's few
seconds. A waybill the search binds to the whole reference is held, and the search's scan gives
its wall clock and whether it was delivered.

The site's 联系我们 menu item leads nowhere, so the help link is its About page, whose contact
block gives the enquiries phone and the complaints email.

Run `LM_PARCEL_TRACKING_NUMBER=… LM_PARCEL_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/lm-parcel/adapter.live.test.ts` with private inputs.
