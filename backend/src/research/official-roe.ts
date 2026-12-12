import {getDocumentProxy} from 'unpdf';
import type {Instrument} from '../watchlist/types';
import type {FinancialMode, IndicatorReading, Material} from './types';
import {chinaPeriodReports} from './cninfo';
import cmaps from './pdf-cmaps.json';

export type PdfText={text:string;x:number;y:number;width:number;height:number};
export type PdfPage={page:number;width:number;height:number;items:PdfText[]};
export type RoeDocument={end:string;values:Partial<Record<FinancialMode,IndicatorReading>>;report?:Material;
  checkedAt:string;stale:boolean;issues:string[]};
export const roeVersion='official-roe-3';
const compact=(text:string)=>text.replace(/\s/g,'').replaceAll('％','%');

// Layout-based extraction. This deliberately accepts only identified report
// tables with explicit period headers and a percent unit. Unknown/scanned layouts
// remain unavailable rather than interpreting a change column as a raw ROE.
export function parseOfficialRoe(stock:Instrument,end:string,pages:PdfPage[],report:Material,documentHash:string,checkedAt:string):RoeDocument {
  const result:RoeDocument={end,values:{},report,checkedAt,stale:false,issues:[]};
  const identity=compact(pages.slice(0,2).flatMap(p=>p.items.map(i=>i.text)).join(''));
  const code=new RegExp('(?:证券|股票|A股)代码[：:]?'+stock.code+'(?:[^0-9]|$)');
  const title=({'03-31':/第?一季度报告/,'06-30':/半年度报告|中期报告/,'09-30':/第?三季度报告/,'12-31':/年度报告/} as Record<string,RegExp>)[end.slice(5)];
  if(stock.market!=='CN' || !code.test(identity) || !title || !new RegExp(end.slice(0,4)+'年(?:'+title.source+')').test(identity))
    return {...result,issues:['原文证券身份或报告期未能核实，未收录加权 ROE。']};
  const quarter=end.slice(5)==='03-31'||end.slice(5)==='09-30';
  for(let index=0;index<pages.length;index++) {
    const page=pages[index],items=page.items.filter(i=>i.text.trim());
    for(const row of items.filter(i=>compact(i.text).includes('加权平均'))) {
      if(/扣除|扣非|非经常|摊薄/.test(compact(row.text)))continue;
      const labelItems=items.filter(i=>i.x<row.x+Math.max(row.width,110)+8 && Math.abs(i.y-row.y)<32)
        .sort((a,b)=>b.y-a.y||a.x-b.x);
      const label=compact(labelItems.map(i=>i.text).join(''));
      if(!/加权平均净资产收益率/.test(label) || !label.includes('%'))continue;
      const bottom=Math.min(row.y,...labelItems.filter(i=>i.y<=row.y && /%|收益率/.test(compact(i.text))).map(i=>i.y))-row.height*.7;
      const top=row.y+row.height*.7;
      // A financial-indicator table can continue on the next PDF page.
      const headerPages=[page,...(index ? [pages[index-1]] : [])];
      for(const headerPage of headerPages) {
        const above=headerPage.items.filter(i=>i.text.trim() && (headerPage!==page || i.y>row.y+15));
        const ytd=above.filter(i=>compact(i.text)==='年初至报告期末').sort((a,b)=>a.y-b.y)[0];
        const current=above.filter(i=>/^(本报告期(?:[（(].*?[）)])?|本期|本年|\d{4}年)$/.test(compact(i.text)) &&
          (!/^\d{4}年$/.test(compact(i.text)) || compact(i.text)===end.slice(0,4)+'年'))
          .filter(i=>!ytd || i.x<ytd.x).sort((a,b)=>a.x-b.x||a.y-b.y)[0];
        if(!current)continue;
        const anchorY=ytd?.y??current.y;
        const headerText=above.filter(i=>Math.abs(i.y-anchorY)<70).map(i=>compact(i.text));
        const comparisonNote=headerText.includes('调整前')&&headerText.includes('调整后')
          ? '本期原文含调整前／调整后的比较列，尚未核验调整后可比原值，暂不计算同比。' : undefined;
        const headers=above.filter(i=>Math.abs(i.y-anchorY)<55 && i.x>=current.x-5 &&
          /^(本报告期|本期|本年|上年同期|上期|年初至报告|\d{4}年)/.test(compact(i.text)))
          .sort((a,b)=>a.x-b.x);
        const distinct=headers.filter((h,i)=>!headers.slice(0,i).some(v=>Math.abs(v.x-h.x)<5));
        const pick=(header:PdfText):string|null=>{
          const before=distinct.filter(i=>i.x<header.x-5).at(-1),after=distinct.find(i=>i.x>header.x+5);
          const left=before?(before.x+before.width+header.x)/2:row.x+row.width+5;
          const right=after?(header.x+header.width+after.x)/2:page.width-20;
          const found=items.filter(i=>i.y>=bottom && i.y<=top && i.x+i.width/2>left && i.x+i.width/2<right &&
            /^[-+−]?\d+(?:\.\d+)?%?$/.test(compact(i.text)));
          if(found.length!==1)return null;
          const value=compact(found[0].text).replace('%','').replace('−','-');
          return Number.isFinite(Number(value)) && Math.abs(Number(value))<10000 ? value : null;
        };
        const add=(mode:FinancialMode,header:PdfText,column:string)=>{
          const value=pick(header);if(value===null)return;
          const source={...report,url:report.url.split('#')[0]+'#page='+page.page,listingId:stock.id,end,mode,page:page.page,
            row:'加权平均净资产收益率（%）',column,documentHash,checkedAt,version:roeVersion,...(comparisonNote?{comparisonNote}:{})};
          const existing=result.values[mode];
          if(existing && existing.value!==value)throw Error('CONFLICTING_OFFICIAL_ROE');
          result.values[mode]={value,change:null,source};
        };
        if(quarter && ytd) {add('quarterly',current,'本报告期');add('cumulative',ytd,'年初至报告期末');}
        else if(end.endsWith('03-31')) {add('quarterly',current,'本报告期');add('cumulative',current,'本报告期（第一季度累计）');}
        else if(end.endsWith('06-30'))add('cumulative',current,'本报告期（上半年）');
        else if(end.endsWith('12-31'))add('annual',current,end.slice(0,4)+'年度');
        if(Object.keys(result.values).length) {
          if(end.endsWith('09-30') && (!result.values.quarterly||!result.values.cumulative))
            result.issues.push('本季与累计的加权 ROE 尚未全部核实，未确认的期间保留缺值或上次原文。');
          return result;
        }
      }
    }
  }
  return {...result,issues:['原文的加权 ROE 指标行、百分比单位或期间表头尚未能可靠核实。']};
}

export async function pdfPages(bytes:Uint8Array,maxPages=8):Promise<PdfPage[]> {
  // Some HKEX PDFs use CID fonts without a ToUnicode map. Bundle the Adobe
  // mapping: extraction must work in Workers without filesystem/CDN access.
  const pdf=await getDocumentProxy(bytes,{useSystemFonts:true,stopAtErrors:true,
    cMapUrl:'https://bundled.invalid/cmaps/',cMapPacked:true,useWorkerFetch:false,
    BinaryDataFactory:class {
      async fetch({kind,filename}:{kind:string;filename:string}) {
        if(kind!=='cMapUrl' || filename!=='Adobe-CNS1-UCS2.bcmap')throw Error('UNSUPPORTED_PDF_CHARACTER_MAP:'+kind+':'+filename);
        return Uint8Array.from(atob(cmaps['Adobe-CNS1-UCS2.bcmap']),c=>c.charCodeAt(0));
      }
    },
  });
  try {
    if(pdf.numPages>2000)throw Error('SOURCE_TOO_MANY_PAGES');
    const pages:PdfPage[]=[];
    for(let number=1;number<=Math.min(pdf.numPages,maxPages);number++) {
      const page=await pdf.getPage(number),content=await page.getTextContent();
      pages.push({page:number,width:page.view[2],height:page.view[3],items:content.items.flatMap(item=>'str' in item?
        [{text:item.str,x:item.transform[4],y:item.transform[5],width:item.width,height:item.height}]:[])});
      page.cleanup();
    }
    return pages;
  } finally {await pdf.loadingTask.destroy();}
}
export async function officialRoe(stock:Instrument,end:string,archive?:(hash:string,bytes:Uint8Array)=>Promise<void>):Promise<RoeDocument> {
  const checkedAt=new Date().toISOString(),reports=await chinaPeriodReports(stock,end);
  const report=reports[0];
  if(!report)return {end,values:{},checkedAt,stale:false,issues:['暂未找到已核实的同季官方财报，可查看公司披露目录。']};
  const response=await fetch(report.url,{headers:{'User-Agent':'Fomo personal issuer research dashboard'},signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('ROE_SOURCE_HTTP_'+response.status);
  if(response.url && new URL(response.url).hostname!=='static.cninfo.com.cn')throw Error('ROE_SOURCE_REDIRECT');
  if(Number(response.headers.get('content-length'))>12*1024*1024)throw Error('SOURCE_TOO_LARGE');
  const reader=response.body?.getReader();if(!reader)throw Error('EMPTY_DOCUMENT');
  const chunks:Uint8Array[]=[];let size=0;
  while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;
    if(size>12*1024*1024){await reader.cancel();throw Error('SOURCE_TOO_LARGE');}chunks.push(next.value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')throw Error('INVALID_PDF');
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');
  const result=parseOfficialRoe(stock,end,await pdfPages(bytes.slice()),report,hash,checkedAt);
  if(archive && Object.keys(result.values).length) {
    await archive(hash,bytes);
    for(const reading of Object.values(result.values))if(reading?.source)
      reading.source.archiveUrl='/api/v1/research/'+encodeURIComponent(stock.id)+'/evidence/'+hash+'?end='+end+'#page='+reading.source.page;
  }
  return result;
}
