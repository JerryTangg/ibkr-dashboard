// Entirely synthetic PDFs, generated in memory. No issuer report is a fixture.
export function syntheticRoePdf(code:string,year:number,quarter:string,cumulative:string):Uint8Array {
  const hex=(value:string)=>Array.from(value,c=>c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
  const text=(value:string,x:number,y:number)=>`BT /F1 10 Tf 1 0 0 1 ${x} ${y} Tm <${hex(value)}> Tj ET`;
  const first=[text('证券代码：'+code,60,780),text('合成公司'+year+'年第三季度报告',60,740),
    text('项目',60,400),text('本报告期',220,400),text('本报告期比上年同期增减',310,400),
    text('年初至报告期末',440,400),text('年初至报告期末比上年同期增减',550,400)].join('\n');
  const second=[text('稀释每股收益',60,742),text('99.99',230,742),text('99.99',470,742),
    text('加权平均净资产收益率',60,700),text('（%）',60,685),text(quarter,230,695),text(cumulative,470,695),
    text('减少',315,700),text('0.64',350,700),text('减少',555,700),text('1.45',580,700)].join('\n');
  const cmap='/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Synthetic-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  const stream=(value:string)=>`<< /Length ${Buffer.byteLength(value)} >>\nstream\n${value}\nendstream`;
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 740 850] /Resources << /Font << /F1 5 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 740 850] /Resources << /Font << /F1 5 0 R >> >> /Contents 9 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /Synthetic /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Synthetic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>',
    stream(cmap),stream(first),stream(second)];
  let body='%PDF-1.7\n';const offsets=[0];
  objects.forEach((object,index)=>{offsets.push(Buffer.byteLength(body));body+=(index+1)+' 0 obj\n'+object+'\nendobj\n';});
  const xref=Buffer.byteLength(body);
  body+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
  body+='trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
  return new Uint8Array(Buffer.from(body));
}
