# Spaceship fixtures

Replies of `GET https://pro-api.spaceshipapp.com/v1/shipment-tracking/<number>`.

- `label.json`: the whole reply to the public sample in [`numbers.json`](../numbers.json), unchanged. The label
  is booked and no carrier has the parcel yet.
- `not-found.json`: the answer, HTTP 404, for a number Spaceship holds no shipment under.

The tests derive their other replies from the sample, with invented scans in the words of Spaceship's
[API documentation](https://spaceshipapp.readme.io/reference/trackings_get).
