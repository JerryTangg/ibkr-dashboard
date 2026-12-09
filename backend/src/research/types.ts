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
  values: Record<string, FinancialValue>;
  indicatorValues?: Record<string, IndicatorReading>;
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
};
export type Meeting = {
  title: string;
  time?: string;
  kind: string;
  materials: Material[];
  excerpt?: {speaker:string; text:string; url:string};
  questions?: {speaker:string; url:string}[];
};
export type PeriodMaterials = {
  end: string;
  reports: Material[];
  meetings: Meeting[];
  checkedAt: string;
  stale: boolean;
  issues: string[];
};
