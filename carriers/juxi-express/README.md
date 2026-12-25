# Juxi Express

Juxi Express parcels use enabled universal providers. The Juxi-only Track718 integration
answers only a request that names it, and uses the carrier the sender selects on its guest
page; it is not native carrier confirmation.
See [Track718](../../providers/track718/README.md).

Juxi Express is 上海驹隙国际物流有限公司 (驹隙物流), a Shanghai cross-border forwarder whose site
is juxiex.com, with express and postal small-parcel lines. Universal providers name it SHJX.

## Numbers

Its waybills are JXC, two letters, ten digits and YQ. Forwarders on the Hualei (华磊) platform
end their waybills with YQ and open them with their own code, as [GZYL](../gzyl/README.md) does,
and Juxi Express's old tracker ran on that platform. A sample on ParcelPanel's Juxi Express page
and parcels a universal provider files under SHJX share the layout. Juxi issues them, so both rules name Juxi: `juxi-express-2` for
the lines coded `YI`, `ZO`, `US` and `ZI` after JXC, and `juxi-express-1` for the others. Readers
type the line's I or O as a 1 or a 0; no carrier issues JXC, a letter and eleven digits, so the
number reads with the letter. A slip in the closing YQ, as a lone Y, is read as YQ too
([`letterSlips.ts`](../../core/detection/letterSlips.ts)).
Parcels the universal providers file under Juxi Express or SHJX also open with JXO or JXU and two
letters, with the same ten digits and YQ, and every such parcel the app tracked was Juxi's. JX
Express, another forwarder, also opens its name with JX, but no page shows its numbers and no
parcel of this shape was its, so `juxi-express-3` names Juxi too.
[DHLink](../dhlink/README.md)'s tracker knows the waybills of the parcels it carries under
Juxi's number. Since only universal providers track Juxi, recognition still asks DHLink about
waybills on the lines it has carried parcels for, `US`, `YI`, `YT`, `ZI` and `ZO`, through its
preferred rule, and a parcel DHLink knows is DHLink's. A
provider naming DHLink beside Juxi names Juxi; one naming DHLink beside the carrier it hands the
parcel to names DHLink.

## Times

Universal providers relay Juxi's rows with Beijing's clock. Its own rows, in China, with no
place, with a place named by a region's and a country's codes, or at the destination's airport,
customs and hand-over placed by the country's code alone, are on that clock. The scans
of the carrier that delivers abroad, which Juxi relays at each facility's wall clock, are read
on their place's clock by the [17TRACK](../../providers/seventeentrack/README.md) adapter
([clock.ts](clock.ts)). A round or a delivery with no place, or with one the gazetteer does not
find, is the delivering carrier's, since Juxi delivers nothing abroad, and takes the destination's
clock where that country keeps one. So do the delivering carrier's announcement that the parcel
will be handed over to it and its scans at the sorting centre. "Customs Clearance
Completed" at Kennedy, on the line to Canada, is on UTC, as [OCK's](../ock-cn/README.md) is.
Some 17TRACK histories also relay the delivering carrier's own feed: rows without the Chinese copy
Juxi writes after the rows it keys in, placed by a town, a state's code and a ZIP code, or UniUni's
"Parcel …" rows, placed by a town, a state's code and `US` between bare commas. Those come at their
instant under Beijing's offset, and keep it.

## Links

No tracking page of the carrier remains, so no link opens one parcel.

## Why there is no adapter

The site's tracking and login links opened a Hualei tracker on a bare address, and later on two
others. The site has commented the last two out, none of the three answers, Hualei's own tracker
does not hold Juxi Express waybills, and the service terms send customers to 17TRACK. So Juxi
Express stays on universal providers.

[Dianxiaomi's Hualei integration list](https://help.dianxiaomi.com/article/customerService/98)
and [Sumool's carrier directory](https://shipping.sumool.com/?pageIndex=17&pagesize=20)
still name Shanghai Juxi. Sumool exposes its shipping-channel catalogue, but neither listing
publishes a replacement guest tracking endpoint. Track718's Juxi listing points to the same
carrier website. No official guest tracking app was found. No ITDIDA, rtb56, Kingtrans or T6
tenant carries Juxi's name. 17TRACK still serves Juxi's own rows under its SHJX carrier, so
Juxi's system answers at an address no public page gives. A working merchant portal address
could establish the current Hualei service; a new waybill alone cannot restore the retired hosts.
Enabled universal providers remain the usable route, and their answer proposes the delivering
carrier, such as GOFO or USPS, as the hand-off once it names that carrier's number.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
