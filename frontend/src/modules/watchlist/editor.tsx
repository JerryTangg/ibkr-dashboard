import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowDown, ArrowUp, GripVertical, Trash2, Undo2} from 'lucide-react';
import type {WatchList} from '@backend/watchlist/types';
import {Button} from '../shared/controls';
import {mergeOrder, request, venueName, visible, type Filter} from './model';

export type Edit = {base:WatchList; mode:'order'|'remove'; held?:string};
export function ListEditor({edit,market,close,saved,reload}:{
  edit:Edit; market:Filter; close:()=>void; saved:(list:WatchList)=>void; reload:()=>Promise<void>;
}) {
  const [rows,setRows]=useState(()=>edit.base.items.filter(i=>visible(market,i)));
  const [selected,setSelected]=useState<string[]>([]), [backup,setBackup]=useState<typeof rows|null>(null);
  const [saving,setSaving]=useState(false), [error,setError]=useState(''), [conflict,setConflict]=useState(false);
  const busy=useRef(false), root=useRef<HTMLDivElement>(null), all=useRef<HTMLInputElement>(null);
  const dragged=useRef(edit.held || ''), lastTarget=useRef('');
  const move=useCallback((id:string,to:string)=>{
    if (!id || id===to || busy.current) return;
    setRows(old=>{
      const from=old.findIndex(i=>i.id===id), dest=old.findIndex(i=>i.id===to);
      if (from<0 || dest<0) return old;
      const next=[...old]; next.splice(dest,0,...next.splice(from,1)); return next;
    });
  },[]);
  useEffect(()=>{
    const selector=edit.mode==='remove'?'.wl-edit-row input':'.wl-grip';
    root.current?.querySelector<HTMLElement>(selector)?.focus({preventScroll:true});
    function hover(x:number,y:number) {
      const id=document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-edit-stock]')?.dataset.editStock;
      if (id && id!==lastTarget.current) {lastTarget.current=id;move(dragged.current,id);}
    }
    const pointer=(e:PointerEvent)=>{if (dragged.current) hover(e.clientX,e.clientY);};
    const touch=(e:TouchEvent)=>{
      if (!dragged.current || !e.touches.length) return;
      if (e.cancelable) e.preventDefault();
      hover(e.touches[0].clientX,e.touches[0].clientY);
    };
    const end=()=>{dragged.current='';lastTarget.current='';};
    window.addEventListener('pointermove',pointer);
    window.addEventListener('pointerup',end); window.addEventListener('touchend',end);
    window.addEventListener('touchmove',touch,{passive:false}); window.addEventListener('touchcancel',end);
    return ()=>{window.removeEventListener('pointermove',pointer);window.removeEventListener('pointerup',end);
      window.removeEventListener('touchmove',touch);window.removeEventListener('touchend',end);window.removeEventListener('touchcancel',end);};
  },[edit.mode,move]);
  useEffect(()=>{if (all.current) all.current.indeterminate=selected.length>0 && selected.length<rows.length;},[selected,rows.length]);
  function toggle(id:string) {setSelected(old=>old.includes(id)?old.filter(v=>v!==id):[...old,id]);}
  async function commit() {
    if (busy.current || conflict) return;
    const ids=mergeOrder(edit.base.items,market,rows.map(i=>i.id));
    if (ids.length===edit.base.items.length && ids.every((v,n)=>v===edit.base.items[n].id)) {close();return;}
    busy.current=true;setSaving(true);setError('');
    try {saved(await request<WatchList>('watchlist',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:edit.base.revision,ids})}));}
    catch(e) {setError((e as Error).message);setConflict((e as {status?:number}).status===409);}
    finally {busy.current=false;setSaving(false);}
  }
  return <div className="wl-editor" ref={root} onKeyDown={e=>{if(e.key==='Escape'&&!saving) close();}}>
    <div className="wl-edit-heading"><h2>{edit.mode==='order'?'调整顺序':'移除股票'}</h2><div>
      <Button size="small" variant="ghost" disabled={saving} onClick={close}>取消</Button>
      <Button size="small" variant="primary" disabled={saving || conflict} onClick={()=>void commit()}>{saving?'保存中…':'完成'}</Button></div></div>
    {error && <p role="alert">{error} {conflict && <Button size="small" onClick={()=>void reload().catch(()=>setError('重新载入失败，请重试'))}>重新载入</Button>}</p>}
    <div className="wl-edit-tools"><label><input ref={all} type="checkbox" disabled={!rows.length || saving} checked={!!rows.length && selected.length===rows.length}
      onChange={e=>setSelected(e.target.checked?rows.map(i=>i.id):[])}/>全选</label>
      <Button variant="ghost" size="small" disabled={!selected.length || saving} onClick={()=>{
        setBackup(rows);setRows(rows.filter(i=>!selected.includes(i.id)));setSelected([]);
      }}><Trash2 size={15}/>移除所选（{selected.length}）</Button>
      {backup && <Button variant="ghost" size="small" disabled={saving} onClick={()=>{setRows(backup);setBackup(null);setSelected([]);}}><Undo2 size={15}/>撤销</Button>}
    </div>
    {rows.map((item,n)=><div key={item.id} data-edit-stock={item.id} className="wl-edit-row">
      <input type="checkbox" aria-label={'选择'+item.name} disabled={saving} checked={selected.includes(item.id)} onChange={()=>toggle(item.id)}/>
      <span className="wl-identity"><strong title={item.name}>{item.name}</strong><small>{venueName(item)} · {item.code}</small></span>
      <div className="wl-arrows">{([[-1,ArrowUp],[1,ArrowDown]] as const).map(([step,Icon])=>
        <Button key={step} variant="ghost" size="icon" disabled={saving || !rows[n+step]} aria-label={(step<0?'上移':'下移')+item.name}
          onClick={()=>move(item.id,rows[n+step].id)}><Icon size={15}/></Button>)}</div>
      <Button variant="bare" className="wl-grip" disabled={saving} aria-label={'拖动排序 '+item.name}
        onPointerDown={e=>{dragged.current=item.id;lastTarget.current=item.id;e.currentTarget.setPointerCapture(e.pointerId);}}
        onPointerCancel={()=>{dragged.current='';}}
        onKeyDown={e=>{const step=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0;
          if (step && rows[n+step]) {e.preventDefault();move(item.id,rows[n+step].id);}
        }}><GripVertical size={18}/></Button>
    </div>)}
    {!rows.length && <p className="wl-editor-empty">当前市场的股票已全部移出草稿。</p>}
  </div>;
}
