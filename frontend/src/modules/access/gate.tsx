import {useCallback, useEffect, useRef, useState, type ReactNode, type FormEvent} from 'react';
import {flushSync} from 'react-dom';
import {Clock3, CloudOff, Eye, EyeOff, LockKeyhole, LogIn, RefreshCw, WifiOff} from 'lucide-react';
import {Button, TextInput, ActionLink} from '../shared/controls';
import {accessRequest, accessTransport, verificationFailure, type LockReason, type UnlockState} from './transport';
import {phoneBridge} from '../iphone/navigation';
import './access.css';

type Status = {unlocked: false; initialized: boolean; setupAllowed?: boolean} | UnlockState;
const screens = {
  loading: ['正在验证访问状态', '验证完成后将继续打开当前页面。', RefreshCw],
  offline: ['网络已断开', '账户内容已隐藏。联网后将自动验证。', WifiOff],
  timeout: ['验证超时', '未能及时确认访问状态。请检查网络后重试。', Clock3],
  unavailable: ['暂时无法验证', '服务暂时不可用。账户内容已隐藏，请稍后重试。', CloudOff],
  signin: ['需要重新登录', '请先登录 ChatGPT，再验证访问密码。', LogIn],
  'local-setup': ['尚未设置访问密码', '请先在本机私有页面设置访问密码。', LockKeyhole],
  login: ['输入访问密码', '验证后查看你的账户信息', LockKeyhole],
  setup: ['设置访问密码', '为账户信息增加一道保护', LockKeyhole],
  reset: ['重设访问密码', '回答找回问题，重新设置密码', LockKeyhole],
} as const;
type View = keyof typeof screens;
function SecretInput({id, label, placeholder, autoComplete, minLength, help}: {id: string; label: string; placeholder: string; autoComplete: string; minLength?: number; help?: string}) {
  const [shown, setShown] = useState(false);
  return <div className="access-field"><label htmlFor={id}>{label}</label><div className="access-secret">
    <TextInput id={id} name={id} type={shown ? 'text' : 'password'} placeholder={placeholder} autoComplete={autoComplete} required minLength={minLength} maxLength={256} aria-describedby={help ? id + '-help' : undefined}/>
    <Button variant="bare" className="access-eye" aria-label={`${shown ? '隐藏' : '显示'}${label}`} aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={20} aria-hidden="true"/> : <Eye size={20} aria-hidden="true"/>}</Button>
  </div>{help && <p id={id + '-help'} className="access-help">{help}</p>}</div>;
}

export function AccessGate({children}: {children: ReactNode}) {
  const [session, setSession] = useState<UnlockState | null>(null), [view, setView] = useState<View>('loading');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [question, setQuestion] = useState('');
  const [retryUntil, setRetryUntil] = useState(0), [now, setNow] = useState(Date.now);
  const [expired, setExpired] = useState(false);
  const form = useRef<HTMLFormElement>(null), heading = useRef<HTMLHeadingElement>(null), errorNode = useRef<HTMLParagraphElement>(null);
  const requestVersion = useRef(0), sessionRef = useRef<UnlockState | null>(null), channel = useRef<BroadcastChannel | null>(null);
  const mounted = useRef(false), lastActivity = useRef(0), activityPending = useRef(false), suspended = useRef(false);
  const checking = useRef<AbortController | null>(null), reconnect = useRef(false);
  function notifyTabs() {
    channel.current?.postMessage({type: 'invalidate'});
    try {localStorage.setItem('fomo-access-event', crypto.randomUUID());} catch { /* BroadcastChannel remains available when storage is disabled. */ }
  }
  const cancelChecks = useCallback(() => {
    requestVersion.current++;
    checking.current?.abort(); checking.current = null;
  }, []);
  const close = useCallback((reason: LockReason) => {
    const hadSession = !!sessionRef.current;
    cancelChecks(); sessionRef.current = null;
    reconnect.current = reason === 'offline' || reason === 'timeout' || reason === 'unavailable';
    document.documentElement.classList.add('access-concealed');
    const update = () => {
      setSession(null); setBusy(false); setError(''); setQuestion('');
      setExpired(reason === 'expired' || reason === 'server');
      setView(suspended.current ? 'loading' : reason === 'local' || reason === 'server' || reason === 'expired' ? 'login' : reason);
    };
    if (mounted.current) {
      if (hadSession) flushSync(update);
      else update();
    }
    if (hadSession && (reason === 'server' || reason === 'expired' || reason === 'signin')) notifyTabs();
  }, [cancelChecks]);
  function accept(state: UnlockState, requestedAt: number) {
    if (!accessTransport.accept(state, requestedAt)) return;
    if (!sessionRef.current) lastActivity.current = Date.now();
    sessionRef.current = state; reconnect.current = false;
    setSession(state); setError(''); setBusy(false); setExpired(false);
    document.documentElement.classList.remove('access-concealed');
  }
  const check = useCallback(async () => {
    if (suspended.current || checking.current || !mounted.current) return;
    const request = new AbortController();
    checking.current = request;
    const version = ++requestVersion.current, started = Date.now();
    if (!sessionRef.current) setBusy(true);
    try {
      const status = await accessRequest<Status>('status', undefined, undefined, request.signal);
      if (!mounted.current || version !== requestVersion.current || suspended.current) return;
      if (status.unlocked === true) {accept(status, started); return;}
      if (status.unlocked !== false || typeof status.initialized !== 'boolean') throw Error('INVALID_STATUS');
      accessTransport.lock(sessionRef.current ? 'expired' : 'local');
      if (!status.initialized) setView(status.setupAllowed ? 'setup' : 'local-setup');
    } catch (e) {
      if (!mounted.current || version !== requestVersion.current) return;
      accessTransport.lock(verificationFailure(e, navigator.onLine));
    } finally {
      if (checking.current === request) checking.current = null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = accessTransport.subscribe(close);
    channel.current = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('fomo-access');
    const onMessage = () => {accessTransport.lock();};
    if (channel.current) channel.current.onmessage = onMessage;
    const storage = (event: StorageEvent) => {if (event.key === 'fomo-access-event') onMessage();};
    const hide = () => {suspended.current = true; accessTransport.lock();};
    const show = () => {
      suspended.current = document.hidden;
      if (!suspended.current) void check();
    };
    const offline = () => accessTransport.lock('offline');
    const online = () => {if (reconnect.current) void check();};
    const visibility = () => {if (document.visibilityState === 'hidden') hide(); else show();};
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('offline', offline); window.addEventListener('online', online);
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show); window.addEventListener('storage', storage);
    const poll = setInterval(() => {if (sessionRef.current && !activityPending.current) void check();}, 15000);
    show();
    return () => {
      mounted.current = false; unsubscribe(); channel.current?.close(); channel.current = null;
      clearInterval(poll); cancelChecks();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', offline); window.removeEventListener('online', online);
      window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show);
      window.removeEventListener('storage', storage); accessTransport.lock();
    };
  }, [check, close, cancelChecks]);

  useEffect(() => {
    if (!session) return;
    const timeout = setTimeout(() => {
      if (sessionRef.current === session) accessTransport.lock('expired');
    }, accessTransport.remaining());
    const activity = (event: Event) => {
      const current = sessionRef.current;
      if (!event.isTrusted || !current || activityPending.current || Date.now() - lastActivity.current < 30000) return;
      if (!accessTransport.valid()) {accessTransport.lock('expired'); return;}
      const started = Date.now();
      lastActivity.current = started; activityPending.current = true;
      const version = ++requestVersion.current;
      void accessRequest('activity', {}, current.csrf).then(state => {
        if (mounted.current && requestVersion.current === version && sessionRef.current && !suspended.current) accept(state, started);
      }).catch(e => {
        if (requestVersion.current === version) accessTransport.lock(verificationFailure(e, navigator.onLine));
      }).finally(() => {activityPending.current = false;});
    };
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) document.addEventListener(type, activity, {passive: true});
    return () => {clearTimeout(timeout); for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) document.removeEventListener(type, activity);};
  }, [session]);
  useEffect(() => {if (!session) {document.title = 'fomo · 私密访问'; heading.current?.focus();}}, [view, session]);
  useEffect(() => {if (!retryUntil) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer);}, [retryUntil]);

  async function resetView() {
    setError(''); setBusy(true); const version = ++requestVersion.current;
    try {const value = await accessRequest<{question: string}>('recovery'); if (version === requestVersion.current) {setQuestion(value.question); setView('reset'); form.current?.reset();}}
    catch (e) {
      if (version !== requestVersion.current) return;
      const reason=verificationFailure(e, navigator.onLine);
      if (reason==='signin' || reason==='server') accessTransport.lock(reason);
      else setError(reason==='timeout' ? '验证超时，请稍后重试' : (e as Error).message);
    }
    finally {if (version === requestVersion.current) setBusy(false);}
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || retryUntil > Date.now()) return;
    const data = new FormData(event.currentTarget), value = (key: string) => String(data.get(key) || '');
    if (view !== 'login' && value('password') !== value('confirmation')) {setError('两次输入的密码不一致'); (form.current?.elements.namedItem('confirmation') as HTMLInputElement | null)?.focus(); return;}
    if (view !== 'login' && [...value('password')].length < 8) {setError('密码至少 8 个字符'); return;}
    if (view === 'setup' && [...value('answer')].length < 8) {setError('私密答案至少 8 个字符'); return;}
    setBusy(true); setError(''); const version = ++requestVersion.current, started = Date.now();
    try {
      const state = await accessRequest(view === 'login' ? 'login' : view === 'setup' ? 'setup' : 'reset', Object.fromEntries(data));
      if (!mounted.current || version !== requestVersion.current || suspended.current) return;
      form.current?.reset(); accept(state, started);
      if (accessTransport.valid()) notifyTabs();
    } catch (e) {
      if (version !== requestVersion.current) return;
      const reason=verificationFailure(e, navigator.onLine);
      if (reason==='signin' || reason==='server') {accessTransport.lock(reason); return;}
      const issue = e as Error & {retryAfter?: number}; setError(issue.name === 'TimeoutError' ? '验证超时，请稍后重试' : issue.message);
      if (issue.retryAfter) {setRetryUntil(Date.now() + issue.retryAfter * 1000); setNow(Date.now());}
      // Leave the question/new password in place; clear the attempted secret.
      const field = form.current?.elements.namedItem(view === 'reset' ? 'answer' : 'password');
      if (field instanceof HTMLInputElement) {field.value = ''; field.focus();}
    } finally {if (version === requestVersion.current) setBusy(false);}
  }
  if (session) return <div data-access-private>{children}</div>;
  const [title, subtitle, Icon] = screens[view];
  const phone = Boolean(phoneBridge(window));
  const needsPassword = view==='login' && expired;
  const waiting = Math.max(0, Math.ceil((retryUntil - now) / 1000));
  return <div className={phone ? 'access-page iphone-access' : 'access-page'}>
    {!phone && <header className="access-header"><a className="access-brand" href="/" aria-label="fomo 首页"><img src="/brand/fomo.png" width={44} height={44} alt=""/><span>fomo</span></a></header>}
    <main className={'access-main access-main--' + view}>
      <section className="access-content" aria-labelledby="access-title">
        {phone && <Icon className={'access-symbol'+(view==='loading'?' spin':'')} aria-hidden="true" size={33} strokeWidth={1.8}/>}
        <h1 id="access-title" ref={heading} tabIndex={-1}>{needsPassword ? '访问已过期' : title}</h1>
        <p className="access-subtitle">{needsPassword ? '请重新输入访问密码，继续查看当前页面。' : subtitle}</p>
        {['login', 'setup', 'reset'].includes(view) ? <form ref={form} key={view} onSubmit={submit} aria-busy={busy}>
          {view === 'reset' && <div className="access-question"><span>找回问题</span><p>{question}</p></div>}
          {view === 'reset' && <SecretInput id="answer" label="答案" placeholder="请输入你设置的答案" autoComplete="off"/>}
          <SecretInput id="password" label={view === 'reset' ? '新密码' : '访问密码'} placeholder={view === 'login' ? '请输入访问密码' : '至少 8 位'} autoComplete={view === 'login' ? 'current-password' : 'new-password'} minLength={view === 'login' ? undefined : 8}/>
          {view !== 'login' && <SecretInput id="confirmation" label={view === 'reset' ? '确认新密码' : '确认密码'} placeholder={view === 'reset' ? '再次输入新密码' : '再次输入密码'} autoComplete="new-password" minLength={8}/>}
          {view === 'setup' && <><div className="access-field access-recovery-field"><label htmlFor="question">找回问题</label><TextInput id="question" name="question" placeholder="设置一个自己记得住的问题" autoComplete="off" required maxLength={200}/></div>
            <SecretInput id="answer" label="答案" placeholder="仅你知道的答案" autoComplete="off" minLength={8} help="答案至少 8 位。请避开姓名、生日等容易被猜到的内容。"/></>}
          {error && <p ref={errorNode} tabIndex={-1} className="access-error" role="alert">{error}</p>}
          {waiting > 0 && <p className="access-help" role="status">请在 {waiting} 秒后重试</p>}
          <Button className="access-submit" variant="primary" type="submit" disabled={busy || waiting > 0}>{busy ? '正在验证…' : view === 'setup' ? '保存并进入' : view === 'reset' ? '确认重设' : '进入账户'}</Button>
          {view === 'login' && <Button className="access-secondary" variant="bare" disabled={busy} onClick={() => void resetView()}>忘记密码？</Button>}
          {view === 'reset' && <Button className="access-secondary" variant="bare" disabled={busy} onClick={() => {requestVersion.current++; setView('login'); setError(''); setQuestion('');}}>返回密码验证</Button>}
        </form> : <div className="access-feedback" role="status">
          {view === 'signin' ? <ActionLink variant="primary" href={'/signin-with-chatgpt?return_to=' + encodeURIComponent(window.location.pathname)}>登录 ChatGPT</ActionLink> : view !== 'loading' && <Button variant="primary" disabled={busy} onClick={() => void check()}>
            <RefreshCw size={17} className={busy?'spin':''}/>{busy?'正在验证…':'重新验证'}
          </Button>}
        </div>}
      </section>
    </main>
  </div>;
}
