import {Component,lazy,Suspense,useLayoutEffect,useState,type ComponentType,type ComponentProps,type ReactNode} from 'react';

class ModuleBoundary extends Component<{children:ReactNode;retry:()=>void;label:string},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if(this.state.failed)return <div className="alert error" role="alert"><span>{this.props.label}加载失败，请重试。</span><button type="button" onClick={this.props.retry}>重试加载</button><button type="button" onClick={()=>window.location.reload()}>刷新当前页面</button></div>;
    return this.props.children;
  }
}
// Suspend the anchor with its target. Navigating away before the page commits
// never schedules a scroll, and leaving before the frame cancels it.
function PageAnchor({id}:{id:string}) {
  useLayoutEffect(()=>{
    const frame=requestAnimationFrame(()=>document.getElementById(id)?.scrollIntoView({block:'start'}));
    return ()=>cancelAnimationFrame(frame);
  },[id]);
  return null;
}

export function deferredModule<C extends ComponentType<any>>(load:()=>Promise<{default:C}>,label:string,
  fallback:ReactNode=<div className="loading" role="status">正在加载{label}…</div>) {
  // React.lazy remembers rejected imports. Replace the shared instance on
  // explicit retry so future route mounts reuse that attempt as well.
  let latest=lazy(load);
  return function Deferred({scrollTarget,...props}:ComponentProps<C> & {scrollTarget?:string}) {
    const [view,setView]=useState(()=>({component:latest,attempt:0}));
    const Loaded=view.component as ComponentType<ComponentProps<C>>;
    function retry() {
      latest=lazy(load);
      setView({component:latest,attempt:view.attempt+1});
    }
    return <ModuleBoundary key={view.attempt} label={label} retry={retry}>
      <Suspense fallback={fallback}>
        <Loaded {...props as ComponentProps<C>}/>
        {scrollTarget && <PageAnchor id={scrollTarget}/>}
      </Suspense>
    </ModuleBoundary>;
  };
}
