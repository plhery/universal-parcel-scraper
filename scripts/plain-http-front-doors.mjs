/**
 * Automatic carriers whose site serves no HTTPS, and why. They have no canary URL: the weekly probe speaks HTTPS
 * only, and a stand-in page would say nothing about the carrier. The catalog accepts them without one, and the probe
 * lists them in its summary instead of probing them. Their portal links may use plain HTTP; every other carrier's
 * must use HTTPS. Remove a carrier once its site answers over HTTPS.
 *
 * @type {Record<string, string>}
 */
export const plainHttpFrontDoors = {
  airmia: 'its tracker is a Hualei tenant on www.airmia.cn:8082, served over plain HTTP only',
  bolai: 'its tracker is a Hualei tenant on 119.45.11.136:8082, served over plain HTTP only',
  bsb: 'its tracker is a Hualei tenant on www.bsbtt.com:8082, served over plain HTTP only',
  dajuxing: 'its tracker is a Hualei tenant on 175.178.206.162:8082, served over plain HTTP only',
  fandaguoji: 'its tracker is an ASP.NET page on the bare address 43.247.68.241:8028, served over plain HTTP only',
  fujie: 'its tracker is a Hualei tenant on www.fujexp.com:8082, served over plain HTTP only',
  fuliyuan: "its tracker is Keppon's tracking page on se.keppon.cn:8057, served over plain HTTP only",
  gaohangda: 'its tracker is a Hualei tenant on 120.24.208.92:8082, served over plain HTTP only',
  gdkl: 'www.gdkuailong.com serves its waybill query over plain HTTP and resets HTTPS connections',
  gyjjwl: "its tracker is Keppon's tracking page on se.keppon.cn:8057, served over plain HTTP only",
  'hengyuan-jiayun': 'its tracker is a Hualei tenant on www.hyjy-exp.com:8082, served over plain HTTP only',
  'hongshu-express': 'hexpress.ca serves its tracker over plain HTTP; its HTTPS certificate does not verify',
  huicheng: 'its tracker is a Hualei tenant on 106.52.137.245:8082, served over plain HTTP only',
  ikyi: 'www.i-kyi.com serves its tracking page and the service behind it over plain HTTP and refuses HTTPS',
  jiajisong: "its tracker is Keppon's tracking page on se.keppon.cn:8056, served over plain HTTP only",
  'jiaying-express': 'its tracker is a Hualei tenant on 106.52.157.110:8082, served over plain HTTP only',
  'jifei-logistics': 'its tracker is a Hualei tenant on 114.132.42.52:8082, served over plain HTTP only',
  jintaida: 'its tracker is a Hualei tenant on 193.112.202.177:8082, served over plain HTTP only',
  junya: 'its tracker is a Hualei tenant on 193.112.163.140:8082, served over plain HTTP only',
  ks2home: 'www.ks2home.de serves its tracker over plain HTTP and refuses HTTPS',
  kuashisu: 'its tracker is a Hualei tenant on www.kss56.cn:8082, served over plain HTTP only',
  meisheng: 'its tracker is a Hualei tenant on www.meishengguoji.com:8082, served over plain HTTP only',
  mingyang: 'its tracker is a Hualei tenant on www.zsmy56.com:8082, served over plain HTTP only',
  pengyuntong: 'its tracker is the 3PL waybill query on 3pl.56news.cn, served over plain HTTP only and refusing HTTPS',
  rheymah: 'its tracker is a Hualei tenant on 49.232.81.9:8082, served over plain HTTP only',
  sanmuzi: 'its tracker is a Hualei tenant on 43.139.105.190:8082, served over plain HTTP only',
  'smurfs-express': "track.smurfsexpress.com serves its tracker over plain HTTP; its HTTPS certificate has expired",
  stonewzealand: 'www.stonewzealand.com serves its site and its GInfo tracker over plain HTTP and refuses HTTPS',
  'tongda-supply-chain': 'its tracker is a Hualei tenant on erp.sztdgyl.com:8082, served over plain HTTP only',
  'topex-logistics': 'its tracker is an rtb56 tenant on tms.topex.group, served over plain HTTP only',
  wanjingda: 'its tracker is a Hualei tenant on www.wjdgj.com:8082, served over plain HTTP only',
  wanxiangyi: 'its tracker is a Kingtrans tenant on 139.224.82.224:8888, served over plain HTTP only',
  weijie: 'its tracker is a Hualei tenant on www.weijie-56.com:8082, served over plain HTTP only',
  'xingyao-lianchang': 'its tracker is a Hualei tenant on www.xylc88.com:8082, served over plain HTTP only',
  yadex: 'yadex.com.cn serves its waybill page over plain HTTP on port 9000 and refuses HTTPS',
  yifei: 'its tracker is a Hualei tenant on www.yf-exprss.com:8082, served over plain HTTP only',
  'yw-supply-chain': 'its tracker is a Kingtrans tenant on 120.79.77.94:8888, served over plain HTTP only',
  'zd-express': 'its tracker is a Hualei tenant on 118.24.145.30:8082, served over plain HTTP only',
  'zhongyun-tongda': 'its tracker is a Hualei tenant on www.gdasgyl.com:8082, served over plain HTTP only',
};
