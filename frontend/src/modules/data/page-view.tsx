'use client';
import {FlexConnection} from './flex-connection';
import {MarketConnection} from './market-connection';
import type {MarketState} from '../shared/market-panel';
import type {Data} from '../shared/ui';
import './data.css';

export function DataPage({data, refresh, market, section, onImport, uploading}: {
  data: Data | null;
  refresh: () => Promise<void>;
  market: MarketState;
  section: string;
  onImport: () => void;
  uploading: boolean;
}) {
  const asOf = data?.days.at(-1)?.date;
  return <div className="data-connections">
    <MarketConnection market={market} hasAccountData={!!asOf}/>
    <FlexConnection onChange={refresh} asOf={asOf} section={section} onImport={onImport} uploading={uploading}/>
  </div>;
}
