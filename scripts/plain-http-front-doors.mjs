/**
 * Automatic carriers whose site serves no HTTPS, and why. They have no canary URL: the weekly probe speaks HTTPS
 * only, and a stand-in page would say nothing about the carrier. The catalog accepts them without one, and the probe
 * lists them in its summary instead of probing them. Their portal links may use plain HTTP; every other carrier's
 * must use HTTPS. Remove a carrier once its site answers over HTTPS.
 *
 * @type {Record<string, string>}
 */
export const plainHttpFrontDoors = {
  fandaguoji: 'its tracker is an ASP.NET page on the bare address 43.247.68.241:8028, served over plain HTTP only',
  fuliyuan: "its tracker is Keppon's tracking page on se.keppon.cn:8057, served over plain HTTP only",
  gdkl: 'www.gdkuailong.com serves its waybill query over plain HTTP and resets HTTPS connections',
  gyjjwl: "its tracker is Keppon's tracking page on se.keppon.cn:8057, served over plain HTTP only",
  'hongshu-express': 'hexpress.ca serves its tracker over plain HTTP; its HTTPS certificate does not verify',
  ikyi: 'www.i-kyi.com serves its tracking page and the service behind it over plain HTTP and refuses HTTPS',
  jiajisong: "its tracker is Keppon's tracking page on se.keppon.cn:8056, served over plain HTTP only",
  ks2home: 'www.ks2home.de serves its tracker over plain HTTP and refuses HTTPS',
  pengyuntong: 'its tracker is the 3PL waybill query on 3pl.56news.cn, served over plain HTTP only and refusing HTTPS',
  'smurfs-express': "track.smurfsexpress.com serves its tracker over plain HTTP; its HTTPS certificate has expired",
  stonewzealand: 'www.stonewzealand.com serves its site and its GInfo tracker over plain HTTP and refuses HTTPS',
  yadex: 'yadex.com.cn serves its waybill page over plain HTTP on port 9000 and refuses HTTPS',
};
