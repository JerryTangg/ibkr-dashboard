import type {PdfPage} from '../../backend/src/research/official-roe';

// Synthetic cells/layouts only. Public issuer report bytes and replay outputs
// belong in ignored private/, never in repository fixtures.
const item=(text:string,x:number,y:number)=>({text,x,y,width:text.length*6,height:10});
export function syntheticTencentPages(year=2031,cost='(60)',gross='40'):PdfPage[] {
  const y=(n:number)=>String(n).replace(/\d/g,d=>'零一二三四五六七八九'[Number(d)]);
  const page:PdfPage={page:1,width:600,height:850,items:[]};
  const add=(text:string,x:number,height:number)=>page.items.push(item(text,x,height));
  add('股份代號：700（港幣櫃台）及80700（人民幣櫃台）',60,800);
  add('截至'+y(year)+'年九月三十日止三個月及九個月業績公佈',60,770);
  add('截至下列日期止三個月',260,730);add(y(year)+'年',260,710);add('九月三十日',260,690);
  add(y(year-1)+'年',420,710);add('九月三十日',420,690);add('（人民幣百萬元）',290,665);
  for(const [label,current,base,height] of [['收入','100','80',630],['收入成本',cost,'(50)',610],['毛利',gross,'30',590],
    ['經營盈利','25','20',570],['期內盈利','22','18',550],['本公司權益持有人應佔盈利','21','17',530],
    ['每股盈利（每股人民幣元）','','',500],['－基本','99','88',480],['－攤薄','1.25','1.00',460],
    ['非國際財務報告準則每股盈利（每股人民幣元）','','',420],['－攤薄','8.88','7.77',400]] as const) {
    add(label,60,height);if(current)add(current,270,height);if(base)add(base,430,height);
  }
  const segment:PdfPage={page:2,width:600,height:850,items:[]},put=(s:string,x:number,v:number)=>segment.items.push(item(s,x,v));
  put('截至下列日期止三個月',300,750);
  for(const [x,n] of [[220,year],[290,year-1],[420,year],[500,year-1]]){put(y(n)+'年',x,725);put('九月三十日',x,705);}
  put('收入',270,685);put('佔收入總額百分比',410,685);put('（人民幣百萬元，另有指明者除外）',250,665);
  for(const [i,[label,current,prior,change,share,priorShare]] of [['增值服務','30','25','20%','30%','31%'],['營銷服務','40','30','33%','40%','38%'],
    ['金融科技及企業服務','20','15','33%','20%','19%'],['其他','10','10','0%','10%','12%'],['本集團','100','80','25%','100%','100%']].entries()) {
    const height=630-i*22;for(const [s,x] of [[label,60],[current,223],[prior,294],[change,368],[share,431],[priorShare,504]] as [string,number][])put(s,x,height);
  }
  return [page,segment];
}
export function syntheticMicrosoftHtml(year=2031) {
  const table=(caption:string,rows:string[][],head='Three Months Ended September 30, '+year+' '+(year-1))=>'<table><caption>'+caption+' (In millions, except per share amounts) (Unaudited)</caption><thead><tr><th>'+head+'</th></tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  return 'Microsoft Corp. Earnings Release FY'+String(year+1).slice(-2)+' Q1 quarter ended September 30, '+year+
    table('MICROSOFT CORPORATION INCOME STATEMENTS', [['Revenue','$150','$100'],['Total cost of revenue','50','40'],['Gross margin','100','60'],['Operating income','60','30'],
      ['Net income','50','25'],['Earnings per share:'],['Basic','99.99','88.88'],['Diluted','$1.25','$1.00'],['Weighted average shares outstanding:'],['Diluted','40','25']])+
    table('BALANCE SHEETS',[['Total assets','$700','$600'],['Total liabilities','300','280']], 'September 30, '+year+' June 30, '+year)+
    table('CASH FLOWS STATEMENTS',[['Net cash from operations','$45','$35'],['Net cash used in investing','(80)','(40)'],['Net cash used in financing','(12)','(10)']])+
    table('SEGMENT RESULTS',[['Productivity and Business Processes'],['Revenue','$70','$50'],['Intelligent Cloud'],['Revenue','$50','$30'],['More Personal Computing'],['Revenue','$30','$20'],['Total'],['Revenue','$150','$100']]);
}
export function syntheticMoutaiPages(year=2031):PdfPage[] {
  return [{page:1,width:600,height:850,items:[item('证券代码：600519 贵州茅台酒股份有限公司',60,800),item(year+'年第三季度主要经营数据公告',60,770),
    item('单位：万元 币种：人民币',360,710),item('按产品档次 按销售渠道 按地区分部',160,680),item('茅台酒',170,650),item('系列酒',235,650),
    item('直销',300,650),item('批发',365,650),item('国内',430,650),item('国外',495,650),item('年初至报告期末的',60,630),item('主营业务收入',60,610),
    ...['100.25','20.75','80.00','41.00','110.00','11.00'].map((s,i)=>item(s,170+i*65,620))]}];
}
export function syntheticStatementPdf(pages:PdfPage[]):Uint8Array {
  const hex=(s:string)=>[...s].map(c=>c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  const stream=(s:string)=>`<< /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`;
  const font=3+pages.length*2,cmap=font+2;
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',`<< /Type /Pages /Kids [${pages.map((_,i)=>(3+i*2)+' 0 R').join(' ')}] /Count ${pages.length} >>`];
  pages.forEach((p,i)=>objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4+i*2} 0 R >>`,
    stream(p.items.map(i=>`BT /F1 6 Tf 1 0 0 1 ${i.x} ${i.y} Tm <${hex(i.text)}> Tj ET`).join('\n'))));
  objects.push(`<< /Type /Font /Subtype /Type0 /BaseFont /Synthetic /Encoding /Identity-H /DescendantFonts [${font+1} 0 R] /ToUnicode ${cmap} 0 R >>`,
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Synthetic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>',
    stream('/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Synthetic-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend'));
  let body='%PDF-1.7\n';const offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(body));body+=(i+1)+' 0 obj\n'+o+'\nendobj\n';});
  const start=Buffer.byteLength(body);body+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF';
  return new Uint8Array(Buffer.from(body));
}
