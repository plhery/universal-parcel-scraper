# Virgin Atlantic Cargo

Virgin Atlantic Cargo parcels use enabled universal providers. There is no dedicated adapter.

Virgin Atlantic Cargo is the cargo service of Virgin Atlantic, the British airline based at London Heathrow, carrying freight on its flights. Track123 lists it as 英国维珍航空公司 and ParcelsApp as Virgin Atlantic Cargo, with its track-your-cargo page on www.virginatlanticcargo.com.

## Numbers

Its myVS guide asks for the master air waybill, Virgin Atlantic's prefix 932 and eight digits with no spaces, so there is no rule beyond the air waybill layout.

## Why there is no adapter

Its tracker is the myVS portal (`https://myvs.virginatlanticcargo.com/app/offerandorder/`), an Accelya Angular app for
tenant `VS`. Before a visitor logs in, it asks its IAM service's `/guest/oauth/token` for a guest token, with the
client `mercator`, the tenant and the Basic authorization its bundle carries, the same for every visitor. The IAM and
shipment services' hosts come from an endpoint configuration the app loads at start from its settings, which is not
served at the paths `assets/setting.json` names, so the shipment lookup and its reply have not been seen. Three
waybills from its public training guide have not been looked up.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
