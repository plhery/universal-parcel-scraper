# Post Aruba

Select Post Aruba to read postal-item history from its IPS Web Tracking site. The adapter
requires the matching item number and reads the location and event for each scan.

The site shows office-local clocks in month/day/year order. It lists scans from oldest to
newest across postal partners. The adapter preserves those clocks and the carrier's order,
including scans from the destination post.

Items Post Aruba issues end in AW. Rule `aruba-post-s10` suggests Post Aruba for them, and
recognition asks its tracker. Items sent to Aruba from abroad are not handed to it: no public
inbound item shows that its tracker holds them.

The site still sends a certificate that has expired, which Node refuses. The adapter trusts it by
its fingerprint, for this host only, through
[trustingExpiredCertificate](../../core/transport/expiredCertificate.ts). A renewed one verifies as
usual; another expired one fails as a transport error until its fingerprint replaces the one in
[adapter.ts](adapter.ts).

Set `ARUBA_POST_TRACKING_NUMBER` and run
`npm run test:carriers:live -- carriers/aruba-post`.
