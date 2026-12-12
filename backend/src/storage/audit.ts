import {bindings} from './bindings';

export async function writeAudit(action:string, actor:string, objectId:string) {
  const {db}=bindings();
  await db.prepare('INSERT INTO audit(id,action,actor,object_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),action,actor,objectId,new Date().toISOString()).run();
}
