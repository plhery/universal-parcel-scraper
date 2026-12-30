# OMGO

OMGO Express cross-border shipments are detected locally and tracked through its
anonymous public HTTP form. Universal providers remain available when the consumer
enables them; their evidence belongs in [COVERAGE.md](../../providers/COVERAGE.md).

## Retrieval

The adapter opens a fresh [tracking page](https://omgoexpress.cn/track-package/)
and reads its page-issued nonce. Cached pages can contain an expired nonce, so
each lookup uses a fresh page URL. Its [official client](https://omgoexpress.cn/wp-content/plugins/saralvy-hualei-integration/pages/frontend/assets/js/script.js)
posts the nonce and whole number as multipart `shi_get_tracking_info` to
`/wp-admin/admin-ajax.php`. No account, browser or persistent session is needed.

The response must name the requested shipment. Generic "Tracking Code not Found"
errors remain inconclusive because they carry no shipment identity. They and an
empty result carry the reason `portal_not_found`, so a consumer can tell OMGO's
answer from an outage. The invoice reference repeats OMGO's own number.

A delivery GOFO made in France says it left the parcel in the mailbox, which is the delivery note.

Scans are staged by their wording as recorded in [statuses.json](statuses.json). The sorting
centre's rows name its city, and an air line's inbound scan the bag it names in brackets, which
the map reads as ellipses. The clearance agent's receipt after the import release is in transit,
as at [4PX](../four-px/README.md). GOFO's rows in France can give its agency's code as their place, which
is none, as in [GOFO France](../gofo-fr/README.md)'s own answer.

## Limitations

Detection covers the observed shipment-number shape, OMGO and thirteen digits; a zero
typed for its letter O reads as the letter, which is how OMGO's tracker knows the number. Facility clocks have no
verified offsets and stay local, including on cross-border histories. GOFO's rows on
a parcel to France are the exception: OMGO writes them on China's clock, as its own. GOFO's order
data has the minute of OMGO's, and on France's clock the deliveries would fall at night. Unloading
at a delivery location does not establish recipient delivery, and a handover
before export does not establish a last-mile delivery run. A delivery partner
remains separate from the OMGO number.

## Testing

`npm run test:carriers:live -- carriers/omgo` accepts `OMGO_TRACKING_NUMBER`
for direct retrieval and recognition, and `OMGO_UNKNOWN_NUMBER` for the
inconclusive error path. Offline tests use synthetic history.
