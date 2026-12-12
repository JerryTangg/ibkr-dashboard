import {useEffect, useState} from 'react';
import {AlertCircle, CheckCheck, Clock3, RefreshCw} from 'lucide-react';
import {Button} from '../shared/controls';
import {date} from '../shared/ui';
import {watchAccountUpdates, type AccountUpdate} from './account-update';
import './account-update.css';

export function AccountUpdateStatus({refresh, onDetails, overviewDate, hideSuccess}: {
  refresh: () => Promise<void>; onDetails: () => void; overviewDate?: string; hideSuccess?: boolean;
}) {
  const [state, setState] = useState<AccountUpdate>({phase: 'idle'});
  useEffect(() => {
    const controller = new AbortController();
    // Deferring until the mount settles avoids duplicate requests in StrictMode.
    const timer = setTimeout(() => void watchAccountUpdates({signal: controller.signal, notify: setState, refresh}), 0);
    return () => {clearTimeout(timer); controller.abort();};
  }, [refresh]);
  useEffect(() => {
    if (state.phase !== 'done') return;
    const timer = setTimeout(() => setState({phase: 'idle'}), 6000);
    return () => clearTimeout(timer);
  }, [state.phase]);
  if (state.phase === 'idle' || (hideSuccess && state.phase === 'done')) return null;
  const busy = state.phase === 'checking' || state.phase === 'pending';
  // Only share the date line when it describes the same snapshot. Attention,
  // pending and date discrepancies always retain their complete message.
  const compact = overviewDate && (state.phase === 'checking' || (state.phase === 'done' && overviewDate === state.asOf));
  return <div className={'account-update-status ' + state.phase + (compact ? ' inline-update' : '')} role="status" aria-live="polite">
    {busy ? <RefreshCw size={16} className="spin" aria-hidden="true"/> : state.phase === 'done' ? <CheckCheck size={16} aria-hidden="true"/> : state.phase === 'waiting' ? <Clock3 size={16} aria-hidden="true"/> : <AlertCircle size={16} aria-hidden="true"/>}
    <span>{compact ? (busy ? '正在检查日报…' : '日报已检查') :
      state.phase === 'checking' ? '正在检查账户日报…' : state.phase === 'pending' ? '正在更新账户日报，可继续查看' : state.phase === 'done' ? `账户日报已检查${state.asOf ? ` · 截至 ${date(state.asOf)}` : ''}` : state.phase === 'waiting' ? `${state.message}${state.asOf ? ` · 截至 ${date(state.asOf)}` : ''}` : state.message}</span>
    {state.phase === 'attention' && <Button variant="ghost" size="small" onClick={onDetails}>查看</Button>}
  </div>;
}
