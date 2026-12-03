import { auOps, AuOpsTracker, type AuOpsTenant } from '../masspack/auOps.js';

/** Meidong's tenant of the AU-OPS platform, which its public tracker names by this host. */
export const MEIDONG: AuOpsTenant = { id: 'meidong-international', host: 'mgdchina.ai-ops.vip' };

/** A tracker of Meidong's orders, with the supplied transport. */
export const meidongTracker = (options: ConstructorParameters<typeof AuOpsTracker>[1] = {}) => new AuOpsTracker(MEIDONG, options);

export const adapter = auOps(MEIDONG);
