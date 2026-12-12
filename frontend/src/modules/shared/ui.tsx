'use client';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import Decimal from 'decimal.js';
import {Star,Activity,ArrowDownLeft,ArrowDownToLine,ArrowRight,ArrowUpRight,BarChart3,Bell,CalendarDays,Check,CheckCheck,ChevronDown,ChevronRight,CircleHelp,Clock3,Database,FileCheck2,FileText,History,LayoutDashboard,LockKeyhole,Menu,MoreHorizontal,RefreshCw,Search,ShieldCheck,Upload,Wallet,X,AlertCircle,BriefcaseBusiness,SlidersHorizontal,LogOut,Layers} from 'lucide-react';
import type {Day,Position,Row,Snapshot} from '@backend/accounting';
import type {OptionsSummary} from '@backend/options-summary';
import type {PerformanceSummary} from '@backend/performance';
import type {AllocationSummary} from '@backend/overview-allocation';
import type {PositionAverageCosts} from '@backend/position-average-cost';

export type Data=Snapshot&{snapshotId:string;averageCosts?:PositionAverageCosts;optionsSummary?:OptionsSummary;performance?:PerformanceSummary;allocation?:AllocationSummary};
export type Tab='overview'|'watchlist'|'positions'|'options'|'reports'|'data'|'cash-transactions'|'more';
export const dec=(v:Decimal.Value=0)=>new Decimal(v);
export const total=(values:Decimal.Value[])=>values.reduce<Decimal>((s,v)=>s.plus(v),dec());
export const money=(value:Decimal.Value,digits=2)=>dec(value).toNumber().toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
export const signed=(value:Decimal.Value)=>`${dec(value).gte(0)?'+':'−'}${money(dec(value).abs())}`;
export const date=(v:string)=>/^\d{8}$/.test(v)?`${v.slice(0,4)}.${v.slice(4,6)}.${v.slice(6,8)}`:v;
export const short=(v:string)=>`${v.slice(4,6)}/${v.slice(6,8)}`;
export const quantity=(v:string)=>dec(v).toNumber().toLocaleString('en-US',{maximumFractionDigits:6});
export const color=(v:Decimal.Value)=>dec(v).gte(0)?'positive':'negative';
export const company=(symbol:string,description?:string)=>description?.trim()||symbol;
export const typeName:Record<string,string>={'FX trade':'换汇','Security trade':'证券交易','Deposits/Withdrawals':'入出金','Dividends':'股息','Withholding Tax':'预扣税','Broker Interest Paid':'借款利息','Broker Interest Received':'现金利息','Payment In Lieu Of Dividends':'代股息','Other Fees':'其他费用'};
export const checkName:Record<string,string>={external_net_flow:'外部净入出金',cash_trade_date:'交易日现金',cash_settled:'已结算现金',securities_lending_net:'证券借贷净额',reconstructed_nav:'净资产重建',nav_change_report:'净资产报表衔接',nav_continuity:'净资产逐日连续性',fx_proceeds:'换汇双币种资金',security_proceeds:'证券成交本金',security_net_cash:'成交净现金',realized_per_execution:'逐笔已实现盈亏',position_quantity:'持仓数量',position_fifo_cost:'FIFO 成本批次',position_mark_value:'持仓估值',position_unrealized:'未实现盈亏',daily_realized_summary_base:'逐日基础币种已实现',eae_execution_links:'期权事件与成交关联',option_cash_pnl_bridge:'期权现金与收益归属'};
export const tabs:{id:Tab;label:string;icon:typeof Activity}[]=[{id:'overview',label:'资产总览',icon:LayoutDashboard},{id:'watchlist',label:'自选',icon:Star},{id:'positions',label:'我的持仓',icon:BriefcaseBusiness},{id:'options',label:'期权工作台',icon:Layers},{id:'reports',label:'报表',icon:BarChart3},{id:'data',label:'数据与连接',icon:Database}];
export function Badge({children,neutral=false}:{children:ReactNode;neutral?:boolean}){return <span className={`badge ${neutral?'neutral':''}`}>{!neutral&&<span className="status-dot"/>}{children}</span>}
export function Logo({symbol}:{symbol:string}){return <span className="ticker-logo" style={{background:'#66758e'}}>{symbol.slice(0,2)}</span>}
export function Metric({title,value,unit='USD',note,accent=false,trend}:{title:string;value:ReactNode;unit?:string;note:ReactNode;accent?:boolean;trend?:string}){return <section className={`metric ${accent?'metric-featured':''}`}><div className="metric-top">{title}<CircleHelp size={14} aria-hidden="true"/></div><div className={`metric-value ${trend||''}`}>{value}<small>{unit}</small></div><div className="metric-note">{note}</div></section>}
export function Empty({children}:{children:ReactNode}){return <div className="empty"><Database size={32}/><p>{children}</p></div>}

