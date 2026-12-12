import {env} from 'cloudflare:workers';

export function bindings() {
  const db=env.DB, bucket=env.BUCKET;
  if(!db||!bucket) throw new Error('STORAGE_UNAVAILABLE');
  return {db,bucket};
}
