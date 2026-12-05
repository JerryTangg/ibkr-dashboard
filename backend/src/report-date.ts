/** Latest completed weekday in the broker's timezone; not a market holiday calendar. */
export function reportThroughDate(now=new Date()):string{
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const day=new Date(`${parts.year}-${parts.month}-${parts.day}T00:00:00Z`);
  do{day.setUTCDate(day.getUTCDate()-1);}while(day.getUTCDay()===0||day.getUTCDay()===6);
  return day.toISOString().slice(0,10).replaceAll('-','');
}
