# Fixtures

The pages of `https://intranet.akropost.com/tracking`, Hispapost's tracking app with Akropost's
logo. `page.html` is the empty form as the host serves it. `not-found.html` is its HTTP 422
answer for an invented barcode: the form again, with the flash message naming the barcode.
`delivered.html` is synthetic, in the layout of the host's answer for a known barcode.

The form and page tokens are replaced; the barcode and clock of `delivered.html` are invented.
