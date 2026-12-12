// Injected by the loopback-only demo server, never by the site or Xcode build.
if (window.parent !== window && window.location.hostname === '127.0.0.1') {
  // Each preview has independent faults. Only synthetic API calls are affected.
  const send = window.fetch.bind(window);
  const scenarios = new Set(['normal','offline','ledger','timeout','busy','expired','signin']);
  let scenario = 'normal';
  const failure = (status,error) => Response.json({error}, {status});
  Object.defineProperty(navigator,'onLine',{get:()=>scenario!=='offline'});
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input,location.href);
    if (url.origin!==location.origin || !url.pathname.startsWith('/api/v1/')) return send(input,init);
    const path=url.pathname.slice('/api/v1/'.length);
    if (path.startsWith('access/') && !['access/status','access/activity','access/state'].includes(path)) {
      return failure(403,'PREVIEW_READ_ONLY');
    }
    if (scenario==='offline') throw new TypeError('Offline');
    if (scenario==='timeout') throw new DOMException('Timed out','TimeoutError');
    if (scenario==='busy') return failure(503,'SERVICE_UNAVAILABLE');
    if (scenario==='signin') return failure(401,'UNAUTHENTICATED');
    if (scenario==='expired') return failure(423,'ACCESS_LOCKED');
    if (scenario==='ledger' && path==='status' && url.searchParams.get('view')==='import') {
      return failure(504,'GATEWAY_TIMEOUT');
    }
    return send(input,init);
  };
  window.addEventListener('preview:scenario',event=>{
    if (!scenarios.has(event.detail)) return;
    const previous=scenario;
    scenario=event.detail;
    if (scenario==='offline') {
      window.dispatchEvent(new Event('offline'));
      return;
    }
    if (scenario==='ledger' && !['/','/positions','/options','/cash/transactions'].includes(location.pathname)) {
      // The simulated navigation bar can be unmounted while offline. Select a
      // page that actually needs a ledger before normal verification resumes.
      history.pushState(null,'','/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    // Use the application's regular reconnect and foreground checks. No test
    // event can supply a session, set a cookie or authorize a business request.
    if (scenario==='ledger' || previous==='ledger' || previous==='offline') window.dispatchEvent(new Event('online'));
    if (previous!=='offline') window.dispatchEvent(new Event('pageshow'));
  });

  // Do not accept credentials, autofill, real sign-in or file imports in the demo.
  const protectPreview = () => {
    for (const form of document.querySelectorAll('#flex-connection-form:not([data-preview]),.access-page form:not([data-preview])')) {
      form.setAttribute('data-preview','');
      for(const input of form.querySelectorAll('input')) {
        input.disabled=true;
        input.placeholder='模拟预览，无需输入';
      }
      if (form.id==='flex-connection-form') {
        const hint=form.querySelector('.negative');
        if(hint) hint.textContent='模拟预览已禁用凭证输入与保存。';
      } else {
        for (const button of form.querySelectorAll('button')) {
          if (button.classList.contains('access-submit')) {
            button.dataset.resume='';button.type='button';button.textContent='模拟验证并返回';
          } else button.hidden=true;
        }
      }
    }
    const signin=document.querySelector('.access-page .access-feedback a:not([data-resume])');
    if (signin) {
      signin.dataset.resume='';
      signin.removeAttribute('href');signin.tabIndex=0;signin.setAttribute('role','button');
      signin.textContent='模拟登录并返回';
    }
  };
  new MutationObserver(protectPreview).observe(document,{subtree:true,childList:true});
  document.addEventListener('submit',event=>{
    if(!event.target.matches('#flex-connection-form,.access-page form'))return;
    event.preventDefault();event.stopImmediatePropagation();
  },true);
  const resume=event=>{
    if (!event.target.closest('.access-page [data-resume]')) return;
    event.preventDefault();event.stopImmediatePropagation();
    window.parent.postMessage('preview:resume',location.origin);
  };
  document.addEventListener('click',event=>{
    if (event.target.matches('input[type="file"]')) event.preventDefault();
    resume(event);
  },true);
  document.addEventListener('keydown',event=>{
    if (event.key==='Enter'||event.key===' ') resume(event);
  },true);
  Object.defineProperty(navigator, 'userAgent', {value: navigator.userAgent+' FomoIOS/1'});
  const bridge = {postMessage(tab) { window.parent.postMessage(tab, location.origin); }};
  Object.defineProperty(window, 'webkit', {value: {messageHandlers: {fomoNavigation: bridge}}});
}
