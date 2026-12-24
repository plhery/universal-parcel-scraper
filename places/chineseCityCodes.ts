/**
 * Chinese cities that forwarders based in China write by two letters that are also a country's code:
 * JCEX's and Qilin's "SH" is Shanghai, not Saint Helena, and Shouwu's and Wochi's "SZ" Shenzhen, not Eswatini.
 */
export const CHINESE_CITY_CODES: Readonly<Record<string, string>> = {
  SH: 'Shanghai', SZ: 'Shenzhen', BJ: 'Beijing', TJ: 'Tianjin', CD: 'Chengdu', SY: 'Shenyang',
};
