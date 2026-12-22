# Fixtures

`pickup.json` and `courier.json` follow the shape of the tracking service's reply for an order:
the order's number, its milestones oldest first with the scans in each grouped by city, a
milestone it has not reached yet marked as future, the current status and the page's widget,
the recipient's initials, address, office and pickup code, which the adapter reads, and the sender's
address and office, phones and coordinates, which it does not. Numbers, names, places, clocks and codes are invented. `not-found.json` is
the reply for a number the service does not know.

`site.json` follows the shape of the site tracker's reply for an order handled in Kazakhstan: its
number with the hyphen, its milestones with the scans in each grouped by city and dated by day,
one not completed yet, the current status with its instant, and the recipient with the office the
order waits at. Its names, places, days and codes are invented. `site-not-found.json` is
the site's reply for an order it does not know.
