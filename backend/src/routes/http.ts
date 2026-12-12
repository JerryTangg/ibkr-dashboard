import {AccountingError} from '../accounting-error';
import type {AccessSession} from '../access';
export type RouteContext={kind:'interactive';request:Request;url:URL;path:string;method:string;actor:string;session:AccessSession};
export type MachineContext={kind:'market';request:Request;url:URL;path:string;method:string};
export {json,noStore} from '../security';

export async function readLimited(request:Request,limit:number):Promise<Uint8Array> {
  if(Number(request.headers.get('content-length')||0)>limit) throw new AccountingError('FILE_TOO_LARGE','文件超过 20 MB 上限');
  const reader=request.body?.getReader();if(!reader) throw new AccountingError('EMPTY_BODY','请求正文为空');
  const chunks:Uint8Array[]=[];let size=0;
  while(true) {const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>limit){await reader.cancel();throw new AccountingError('FILE_TOO_LARGE','文件超过 20 MB 上限');}chunks.push(r.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return bytes;
}
