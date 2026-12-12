import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {House, BriefcaseBusiness, Star, Layers, Ellipsis} from 'lucide-react';

export function decoratePreview(html:string) {
  for (const [name,icon] of Object.entries({overview:House,positions:BriefcaseBusiness,watchlist:Star,options:Layers,more:Ellipsis})) {
    html=html.replace('{{'+name+'}}',renderToStaticMarkup(createElement(icon,{size:23,strokeWidth:2.15,'aria-hidden':true})));
  }
  return html;
}
