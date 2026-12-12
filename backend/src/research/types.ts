import type {Instrument} from '../watchlist/types';

export type FinancialMode = 'quarterly' | 'cumulative' | 'annual';
export type Statement = 'highlights' | 'income' | 'balance' | 'cash';
export type IndicatorGroup = 'profitability' | 'growth' | 'cash' | 'operations' | 'solvency';
export type IndicatorUnit = 'percent' | 'amount' | 'times' | 'turns';
export type FinancialIndicator = {
  id: string;
  label: string;
  group: IndicatorGroup;
  unit: IndicatorUnit;
  formula: string;
};
export type IndicatorReading = {
  value: string | null;
  change: string | null;
  reason?: string;
  inputs?: {label:string; value:string}[];
  comparison?: MetricComparison;
  source?: IndicatorEvidence;
  comparisonNote?: string;
};
export type PeriodReference = {id:string;label:string;start:string;end:string;mode:FinancialMode};
export type MetricComparison = {
  period: PeriodReference | null;
  value: string | null;
  comparable: boolean;
  reason?: string;
  source?: IndicatorEvidence;
  financialSources?: FinancialEvidence[];
  reports?:Material[];
};
export type IndicatorEvidence = Material & {
  listingId: string;
  end: string;
  mode: FinancialMode;
  page: number;
  row: string;
  column: string;
  documentHash: string;
  checkedAt: string;
  version: string;
  archiveUrl?: string;
  comparisonNote?: string;
};
export type Material = {
  title: string;
  url: string;
  source: string;
  language?: string;
  format?: string;
  published?: string;
};
export type FinancialValue = {
  value: string;
  yoy: string | null;
  derived: boolean;
  comparison?: MetricComparison;
  sources?: FinancialEvidence[];
  comparisonNote?: string;
};
/** One signed original cell; displayed amounts can have an explicit direction. */
export type FinancialEvidence = Material & {
  listingId:string;
  issuer:string;
  statement:Exclude<Statement,'highlights'>|'segments';
  standard:string;
  currency:string;
  start:string;
  end:string;
  mode:FinancialMode|'instant';
  row:string;
  column:string;
  raw:string;
  rawValue:string;
  unit:string;
  scale:string;
  direction:'as-reported'|'expense';
  denominator?:string;
  page?:number;
  section?:string;
  documentHash?:string;
  version:string;
  checkedAt:string;
  archiveUrl?:string;
  field?:string;
};
export type FinancialMetric = {
  id: string;
  label: string;
  sourceLabel?: string;
  statement: Exclude<Statement, 'highlights'>;
  highlight?: boolean;
  perShare?: boolean;
  instant?: boolean;
};
export type FinancialPeriod = {
  id: string;
  label: string;
  mode: FinancialMode;
  start: string;
  end: string;
  currency: string;
  standard: string;
  fiscalYear?: number;
  fiscalQuarter?: number;
  values: Record<string, FinancialValue>;
  indicatorValues?: Record<string, IndicatorReading>;
  missingValues?: Record<string,string>;
  reports?:Material[];
};
export type Research = {
  instrument: Instrument;
  metrics: FinancialMetric[];
  indicators?: FinancialIndicator[];
  periods: FinancialPeriod[];
  directories: Material[];
  source: Material;
  checkedAt: string;
  stale: boolean;
  issues: string[];
  statementHistory?:Record<string,FinancialPeriod[]>;
};
export type Meeting = {
  title: string;
  time?: string;
  date?: string;
  kind: string;
  materials: Material[];
  excerpt?: {speaker:string; text:string; url:string};
  questions?: {speaker:string; firm?:string; url?:string; verifiedAnchor?:boolean}[];
};
export type DisclosedIndicators = {
  periods: {id:string;indicatorValues:Record<string, IndicatorReading>}[];
  checkedAt:string;
  stale:boolean;
  issues:string[];
};
export type LatestDisclosure = {
  id:string;
  label?:string;
  material: Material | null;
  kind: 'report' | 'earnings' | null;
  checkedAt:string;
  stale:boolean;
  status:'ready'|'empty'|'error';
  reason?:string;
};
export type PeriodMaterials = {
  end: string;
  reports: Material[];
  meetings: Meeting[];
  checkedAt: string;
  stale: boolean;
  issues: string[];
};
export type SegmentRow = {
  id:string;label:string;originalLabel:string;value:string;priorValue:string|null;
  share:string|null;yoy:string|null;shareBasis:'disclosed'|'calculated';yoyBasis:'disclosed'|'calculated';
  reason?:string;sources:FinancialEvidence[];
};
export type RevenueSegments = {
  listingId:string;period:PeriodReference;currency:string;standard:string;
  status:'ready'|'unavailable'|'error';dimension:'业务'|'产品'|'地区'|'渠道';
  denominator:{label:string;value:string|null;priorValue:string|null;yoy:string|null;priorPeriod:PeriodReference|null};
  rows:SegmentRow[];sources:FinancialEvidence[];coverage:'complete'|'partial';
  note:string;alternative?:PeriodReference;checkedAt:string;stale:boolean;issues:string[];
};
