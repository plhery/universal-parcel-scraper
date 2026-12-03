import { iplusAdapter, type IplusTenant } from '../domex-do/iplus.js';
import { statusMap } from './status.js';

export const TENANT: IplusTenant = { id: 'tupaq', provider: 'Tupaq Courier', url: 'https://app.iplus.com.do/tupaq/fe/lg-es/ut/Estatus.aspx', statusMap };

export const adapter = iplusAdapter(TENANT);
