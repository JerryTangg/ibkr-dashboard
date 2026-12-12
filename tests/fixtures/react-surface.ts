import {act, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';

// Minimal host for the React client renderer. No browser, timers or network.
// Only text, DOM tree mutations and delegated click events are exercised here.
class Host extends EventTarget {
  nodeName: string;
  nodeType: number;
  ownerDocument?: Host;
  parentNode?: Host;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  style = {};
  children: Host[] = [];
  attrs: Record<string,string> = {};
  private text = '';
  constructor(readonly tagName: string, doc?: Host) {
    super(); this.nodeName = tagName; this.ownerDocument = doc;
    this.nodeType = tagName === '#text' ? 3 : 1;
  }
  setAttribute(name: string, value: string) {this.attrs[name] = value;}
  removeAttribute(name: string) {delete this.attrs[name];}
  appendChild(node: Host) {this.children.push(node); node.parentNode = this;}
  removeChild(node: Host) {this.children.splice(this.children.indexOf(node),1); node.parentNode = undefined;}
  insertBefore(node: Host, next: Host) {this.children.splice(this.children.indexOf(next),0,node); node.parentNode = this;}
  set textContent(value: string) {this.text = value; this.children = [];}
  get textContent(): string {return this.text + this.children.map(n=>n.textContent).join('');}
  get firstChild() {return this.children[0];}
  get nextSibling(): Host | undefined {return this.parentNode?.children[this.parentNode.children.indexOf(this)+1];}
  find(match: (node: Host)=>boolean): Host | undefined {
    if (match(this)) return this;
    for (const node of this.children) {const found = node.find(match); if (found) return found;}
  }
}

export function reactSurface() {
  const frames = new Map<number,FrameRequestCallback>(), scrolls: string[] = [], failures: unknown[] = [];
  let nextFrame = 0;
  const doc = new Host('DOCUMENT'), target = new Host('DIV', doc);
  const win = Object.assign(new EventTarget(), {document: doc, HTMLIFrameElement: class {}});
  Object.assign(doc, {
    nodeType: 9, defaultView: win, activeElement: new Host('BODY', doc),
    createElement: (tag: string) => Object.assign(new Host(tag.toUpperCase(),doc), {
      scrollIntoView(this: Host) {scrolls.push(this.attrs.id);},
    }),
    createTextNode: (text: string) => Object.assign(new Host('#text',doc),{textContent:text}),
    getElementById: (id: string) => target.find(node=>node.attrs.id===id),
  });
  const globals = {
    document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => {frames.set(++nextFrame,callback);return nextFrame;},
    cancelAnimationFrame: (frame: number) => frames.delete(frame),
  };
  const previous = Object.keys(globals).map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
  Object.assign(globalThis, globals);
  const root = createRoot(target as unknown as HTMLElement,{onCaughtError:error=>failures.push(error)});
  return {
    scrolls, failures,
    text: () => target.textContent,
    render: async (node: ReactNode) => act(async () => {root.render(node);}),
    click: async (label: string) => act(async () => {
      const button = target.find(node=>node.tagName==='BUTTON' && node.textContent===label);
      if (!button) throw Error('Missing button: '+label);
      const event = new Event('click',{bubbles:true});
      Object.defineProperty(event,'target',{value:button});
      target.dispatchEvent(event);
    }),
    frame() {const batch = Array.from(frames.values()); frames.clear(); for (const callback of batch) callback(0);},
    async dispose() {
      try {await act(async () => {root.unmount();});}
      finally {
        for (const [key,descriptor] of previous) {
          if (descriptor) Object.defineProperty(globalThis,key,descriptor);
          else Reflect.deleteProperty(globalThis,key);
        }
      }
    },
  };
}
