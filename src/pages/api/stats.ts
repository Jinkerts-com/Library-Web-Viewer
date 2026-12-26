import { db } from '../../lib/db';
import { ensureLockState, getLockState } from '../../lib/mediaAccess';
import { createStatsHandler } from '../../lib/statsHandler';

export const GET = createStatsHandler({ db, ensureLockState, getLockState });
