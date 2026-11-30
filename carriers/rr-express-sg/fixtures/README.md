# Fixtures

Each fixture follows RR Express's GETOnline page for one number, `go/plm-tracking?stid=rr&cn=`,
trimmed to the markup around the history and the script the server writes it into, block for
block as the page writes it, with the reCAPTCHA site key of its proof-of-delivery form blanked.

`returned.html` is the reply for the Trustpilot sample in [`numbers.json`](../numbers.json):
RR's delivery rounds in Singapore for a parcel SkyQuick carried, up to a failed attempt and the
parcel's return to SkyQuick, with a service type and the sender's reference. `not-found.html` is
the reply for the archived TCK Express sample, which the tracker no longer holds.
