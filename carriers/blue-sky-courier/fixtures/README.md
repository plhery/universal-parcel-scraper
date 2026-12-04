Pages of Blue Sky Courier's `GET authorcodesoftware.in/bluesky/mastertracking.aspx?AWB=<number>`.
`not-found.html` is the live answer for an invented docket: the page with "No Details found!" and the
number in its hidden `hdfileld` field. No Blue Sky Courier docket is public, so
`in-transit-synthetic.html` is invented in the layout the tracker answers a found docket with (the
heading table's `txtConsignment1`, `txtBookingDate`, `txtStatus`, `txtFrom`, `txtTo`, and dated rows
in `divDetails`), with its view state emptied and only the row wordings the tracker writes.
