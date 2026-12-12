export type Release = {
  date: string;
  time: string | null;
  approximate?: boolean;
  timeZone: string;
  session: 'before_open' | 'after_close' | 'unspecified';
  source: {title: string; url: string; published: string | null; evidence: string; hash: string};
};

export type EarningsSchedule = {
  issuer: string;
  company: string;
  status: 'confirmed' | 'pending' | 'cancelled' | 'unavailable' | 'unsupported';
  event: Release | null;
  lastKnown?: Release;
  checkedAt: string | null;
  attemptedAt: string;
  reason: string;
  directory?: string;
  notice?: Release['source'];
  failureCode?: string;
  sourceRevision?: number;
};

export type ContractEarnings = {
  conid: string;
  status: 'before_expiry' | 'outside_expiry' | 'uncertain' | 'pending' | 'cancelled' | 'unavailable' | 'unsupported' | 'elapsed';
  reason: string;
  schedule: EarningsSchedule;
};

export type OptionEarningsResponse = {snapshotId: string; evaluatedAt: string; items: ContractEarnings[]};
