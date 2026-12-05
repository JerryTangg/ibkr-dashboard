export const noStore = {'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'};
export function authorize(request: Request): string | null {
  return request.headers.get('oai-authenticated-user-id');
}
export function sameOrigin(request: Request,expectedOrigin?:string): boolean {
  const origin = request.headers.get('origin');
  return !!origin && origin === (expectedOrigin||new URL(request.url).origin) && request.headers.get('sec-fetch-site') !== 'cross-site';
}
export function json(value: unknown, status = 200, extra:Record<string,string> = {}): Response {
  return Response.json(value,{status,headers:{...noStore,...extra}});
}
