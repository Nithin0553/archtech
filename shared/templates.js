// Starter architectures use only existing registered component types and rules.
(function(factory){
  const templates=factory();
  if(typeof module==='object'&&module.exports)module.exports=templates;
  if(typeof window!=='undefined')window.ArchtechTemplates=templates;
})(function(){
  const defs=[
    {id:'web-api',title:'Web app + API + SQL',types:['web','cdn','gateway','service','sql'],edges:[[0,1],[1,2],[2,3],[3,4]]},
    {id:'async-worker',title:'Async processing pipeline',types:['web','gateway','service','queue','worker','storage'],edges:[[0,1],[1,2],[2,3],[3,4],[4,5]]},
    {id:'static-site',title:'Static content delivery',types:['web','cdn','storage'],edges:[[0,1],[1,2]]},
    {id:'service-observability',title:'Service + cache + monitoring',types:['web','gateway','service','cache','monitor'],edges:[[0,1],[1,2],[2,3],[2,4]]},
  ];
  function createTemplate(id,engine){
    const def=defs.find(t=>t.id===id);
    if(!def)throw new Error('Unknown starter template.');
    const nodes=def.types.map((type,i)=>({
      id:`n${i+1}`,type,name:engine.T[type][0],
      x:(engine.T[type][1]+.5)/4,
      y:75+def.types.slice(0,i).filter(t=>engine.T[t][1]===engine.T[type][1]).length*100,
    }));
    const edges=def.edges.map(([a,b])=>({from:nodes[a].id,to:nodes[b].id,label:engine.RULES[nodes[a].type][nodes[b].type].label}));
    return {nodes,edges,n:nodes.length+1};
  }
  return {definitions:defs.map(({id,title})=>({id,title})),createTemplate};
});
