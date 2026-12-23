/* Dependency-free JSON/SVG export. This module also runs under Node for tests. */
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ArchtechExport = api;
})(function () {
  'use strict';
  const xml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>\"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&apos;'}[ch]));
  function verify(diagram) {
    if (!diagram || typeof diagram !== 'object' || !Array.isArray(diagram.nodes) || !Array.isArray(diagram.edges))
      throw new Error('A design must have nodes and edges arrays.');
    if (diagram.nodes.length > 80 || diagram.edges.length > 180) throw new Error('This design exceeds the component or connection limit.');
    const ids = new Set();
    for (const n of diagram.nodes) {
      if (!n || typeof n.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(n.id) || ids.has(n.id) ||
        typeof n.name !== 'string' || n.name.length < 1 || n.name.length > 80 ||
        !Number.isFinite(n.x) || n.x < 0 || n.x > 1 || !Number.isFinite(n.y) || n.y < 0 || n.y > 12000 ||
        (n.type != null && typeof n.type !== 'string')) throw new Error('Invalid component data.');
      ids.add(n.id);
    }
    for (const e of diagram.edges) {
      if (!e || !ids.has(e.from) || !ids.has(e.to) || e.from === e.to || typeof e.label !== 'string' || e.label.length > 60)
        throw new Error('Invalid connection data.');
    }
    return diagram;
  }
  function importJson(text) {
    if (typeof text !== 'string' || text.length > 300000) throw new Error('JSON file is too large.');
    let data;
    try { data=JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
    const diagram = JSON.parse(JSON.stringify(verify(data && data.diagram ? data.diagram : data)));
    const seq = diagram.nodes.reduce((max,node)=>{
      const match=/^n([0-9]+)$/.exec(node.id);
      return match?Math.max(max,Number(match[1])+1):max;
    },diagram.nodes.length+1);
    if(!Number.isSafeInteger(diagram.n)||diagram.n<seq)diagram.n=seq;
    return {diagram, title:typeof data.title === 'string' ? data.title.slice(0,80) : 'Imported architecture'};
  }
  function toJson(diagram,title) {
    verify(diagram);
    return JSON.stringify({format:'archtech-diagram',version:1,title:String(title||'Untitled architecture').slice(0,80),diagram},null,2)+'\n';
  }
  function wrapLines(name) {
    const chunks = String(name).match(/.{1,23}/gu) || [];
    return chunks.slice(0,3); // full name remains in <title> for accessibility
  }
  function toSvg(diagram, title, dark = false) {
    verify(diagram);
    const W=1200, H=Math.min(12100,Math.max(540,...diagram.nodes.map(n=>n.y+100)));
    const bg=dark?'#10151d':'#ffffff', panel=dark?'#1b2430':'#f7f9fc';
    const ink=dark?'#edf1f7':'#192638', stroke=dark?'#58dda9':'#147a56';
    const cols=['Clients','Edge','Application','Data and messaging'];
    const bgRects=cols.map((name,i)=>`<rect x="${300*i}" y="0" width="300" height="${H}" fill="${i%2===0?bg:panel}"/><text x="${300*i+150}" y="28" text-anchor="middle" fill="${ink}" font-size="14" font-weight="600">${xml(name)}</text>`).join('');
    const byId=new Map(diagram.nodes.map(n=>[n.id,n]));
    const lines=diagram.edges.map(e=>{
      const a=byId.get(e.from),b=byId.get(e.to),x1=a.x*W,y1=a.y+25,x2=b.x*W,y2=b.y+25;
      const dir=x2>=x1?1:-1, sx=x1+dir*68, tx=x2-dir*72, mid=(sx+tx)/2;
      const d=`M ${sx.toFixed(1)} ${y1.toFixed(1)} C ${mid.toFixed(1)} ${y1.toFixed(1)}, ${mid.toFixed(1)} ${y2.toFixed(1)}, ${tx.toFixed(1)} ${y2.toFixed(1)}`;
      return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="2.5" marker-end="url(#arrow)"/><text x="${mid.toFixed(1)}" y="${((y1+y2)/2-9).toFixed(1)}" text-anchor="middle" fill="${ink}" font-size="11">${xml(e.label)}</text>`;
    }).join('');
    const nodes=diagram.nodes.map(n=>{
      const x=Math.max(1,Math.min(W-137,n.x*W-68)),y=n.y, parts=wrapLines(n.name),height=Math.max(50,24+parts.length*16);
      const txt=parts.map((s,i)=>`<tspan x="${(x+68).toFixed(1)}" dy="${i?16:0}">${xml(s)}</tspan>`).join('');
      return `<g><title>${xml(n.name)}</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="136" height="${height}" rx="9" fill="${panel}" stroke="${stroke}" stroke-width="2"/><text x="${(x+68).toFixed(1)}" y="${(y+22).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="600" fill="${ink}">${txt}</text></g>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${xml(title || 'Archtech architecture')}"><defs><marker id="arrow" markerWidth="9" markerHeight="9" refX="8" refY="5" orient="auto"><path d="M 0 0 L 10 5 L 0 10 Z" fill="${stroke}"/></marker></defs><rect width="${W}" height="${H}" fill="${bg}"/>${bgRects}${lines}${nodes}</svg>`;
  }
  return {importJson,toJson,toSvg,verify};
});
