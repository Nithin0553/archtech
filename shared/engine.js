// Shared, framework-independent architecture rules for the browser and server.
// Keep all component types and connection rules in this single source of truth.
(function (root, factory) {
  const engine = factory();
  if (typeof module === 'object' && module.exports) module.exports = engine;
  if (typeof window !== 'undefined') window.SystemDesignEngine = engine;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
// type: [name, layer column, position in the request flow]
const T = {
  web:['Web app',0,0], mobile:['Mobile app',0,0], iot:['IoT device',0,0],
  dns:['DNS',1,1], cdn:['CDN',1,2], waf:['Firewall (WAF)',1,3], lb:['Load balancer',1,4], gateway:['API gateway',1,5],
  service:['Service',2,6], function:['Serverless function',2,6], worker:['Background worker',2,8], auth:['Auth service',2,6.5], external:['Third-party API',2,9], monitor:['Monitoring',2,10],
  sql:['SQL database',3,9], nosql:['NoSQL database',3,9], cache:['Cache',3,9], storage:['Object storage',3,9], search:['Search index',3,9], warehouse:['Data warehouse',3,9], queue:['Message queue',3,7]
};
const CLIENTS = new Set(['web','mobile','iot']);
const DATA = new Set(['sql','nosql','cache','storage','search','warehouse','queue']);
const PRIVATE = new Set(['sql','nosql','cache','search','warehouse','queue']);
const PASS = new Set(['dns','cdn','waf','lb']);           // forward traffic without checking who is asking
const EDGE = new Set(['dns','cdn','waf','lb','gateway']);

/* ---------- connection rules: RULES[from][to] ---------- */
const RULES = {};
function rule(from, to, label, note, special){
  for (const f of from.split(' ')) for (const t of to.split(' ')) (RULES[f] ||= {})[t] = {label, note, special};
}
rule('web mobile','dns','DNS lookup'); rule('web mobile','cdn waf lb gateway service function','HTTPS');
rule('web mobile','storage','signed URL','Use short-lived signed URLs, never storage keys.');
rule('web mobile','auth','sign-in'); rule('web mobile','external','SDK','Only use keys that are safe to make public.');
rule('web mobile','monitor','error reports');
rule('mobile','iot','Bluetooth / LAN','Works only while the two are near each other.');
rule('iot','dns','DNS lookup'); rule('iot','waf lb gateway service function','HTTPS');
rule('iot','queue','MQTT','Needs a broker built for devices, with credentials per device.');
rule('iot','storage','signed upload'); rule('iot','auth','device auth'); rule('iot','monitor','telemetry');

rule('dns','cdn waf lb gateway service','resolves to');
rule('dns','function','resolves to','Needs a custom domain on the function.');
rule('dns','storage','resolves to','This is static website hosting.');
rule('cdn','waf lb gateway service storage function','origin fetch');
rule('waf','cdn lb gateway service function','clean traffic');
rule('lb','service function lb gateway waf','forwards');
rule('lb','sql nosql cache search','TCP','Only as an internal balancer across replicas.');
rule('gateway','service function lb','routes'); rule('gateway','auth','checks token'); rule('gateway','external','proxies');
rule('gateway','storage queue nosql','integration','Managed gateways support this, but no code of yours runs in between.');

rule('service function worker','service function','calls');
rule('service function worker','sql','SQL'); rule('service function worker','nosql','read/write');
rule('service function worker','cache','get/set'); rule('service function worker','storage','files');
rule('service function worker','search','query'); rule('service function worker','warehouse','loads');
rule('service function worker','queue','publishes'); rule('service function worker','external','API call');
rule('service function worker','auth','verifies'); rule('service function worker','lb gateway','internal call');
rule('service function worker','cdn','purge','For clearing cached content.');
rule('function','sql','SQL','Use a connection pooler, or many functions can exhaust the database.');

rule('external','waf lb gateway service function','webhook');
rule('external','web mobile','push','Goes through a push service such as APNs, FCM or Web Push.',true);
rule('external','warehouse','ETL','Typical of managed data pipeline tools.',true);
rule('auth','sql nosql cache','user data'); rule('auth','external','federation');
rule('monitor','external','alerts',null,true); rule('monitor','storage','archive',null,true);

rule('queue','worker function service','delivers');
rule('queue','queue','fan-out',null,true);
rule('queue','storage warehouse search','sink','Needs a sink connector.',true);
rule('sql','sql','replication',null,true); rule('nosql','nosql','replication',null,true); rule('cache','cache','replication',null,true);
rule('sql','warehouse','ETL','Needs a scheduled or streaming pipeline.',true);
rule('sql','search queue','CDC','Needs a change-data-capture connector.',true);
rule('sql nosql','storage','backups',null,true);
rule('nosql','function queue','change stream','Needs a database with change streams, such as DynamoDB or MongoDB.',true);
rule('nosql','warehouse search','sync','Needs a sync pipeline.',true);
rule('storage','function queue','event','Fires when a file is added or changed.',true);
rule('storage','warehouse','bulk load',null,true); rule('warehouse','storage','export',null,true);
rule(Object.keys(T).filter(k => !CLIENTS.has(k) && k !== 'monitor').join(' '),'monitor','metrics');

/* ---------- custom components ---------- */
const CLAIMS = [
  [/(zero|no|0 ?ms)[ -]?latency|faster than light/i, 'Every network hop takes time, so nothing has zero latency.'],
  [/(infinite(ly)?|unlimited|limitless)[ -]?(storage|memory|capacity|scal|throughput|bandwidth|speed|database|db|cache|server|queue|compute)/i, 'Storage, memory and throughput always have a physical limit.'],
  [/100 ?% ?(uptime|availab|reliab)|never (fails?|crash(es)?|goes? down)|(fail|crash)[ -]?proof/i, 'Hardware and networks fail. Plan for recovery instead.'],
  [/unhackable|100 ?% ?secur|perfectly secur/i, 'No system is completely secure. Add layers of protection instead.'],
  [/quantum (db|database|server|cache|storage)|time[ -]travel|perpetual motion/i, "You can't run this as part of a production system today."]
];
const GUESS = [
  ['auth', /auth|identity|log ?in|\bsso\b|okta|cognito|keycloak/],
  ['external', /stripe|paypal|twilio|sendgrid|mailgun|payment gateway|openai|anthropic|slack|google maps|third[ -]party|algolia|\bapns\b|\bfcm\b/],
  ['worker', /worker|consumer|cron|batch|scheduler|\bjobs?\b/],
  ['function', /lambda|serverless|\bfunctions?\b/],
  ['cache', /redis|memcache|cach/],
  ['queue', /kafka|rabbit|\bsqs\b|\bsns\b|pub ?\/?-?sub|kinesis|\bnats\b|queue|event (bus|stream|hub)|eventbridge|mqtt|broker|messag/],
  ['warehouse', /warehouse|snowflake|bigquery|redshift|databricks|clickhouse/],
  ['search', /elastic|opensearch|solr|meili|search/],
  ['nosql', /nosql|mongo|dynamo|cassandra|firestore|couch|neo4j|graph ?(db|database)/],
  ['sql', /sql|postgres|oracle|maria|aurora|cockroach|\bdb\b|database/],
  ['storage', /\bs3\b|blob|bucket|storage|minio|\bgcs\b|data lake/],
  ['gateway', /gateway|\bkong\b|apigee/],
  ['lb', /load ?balanc|nginx|haproxy|\b[an]lb\b|\belb\b|reverse proxy|ingress/],
  ['cdn', /\bcdn\b|cloudfront|akamai|fastly|cloudflare|content delivery/],
  ['waf', /\bwaf\b|firewall|ddos|security layer/],
  ['dns', /\bdns\b|route ?53/],
  ['monitor', /monitor|logging|\blogs?\b|prometheus|grafana|datadog|sentry|splunk|metrics|tracing|observab/],
  ['iot', /\biot\b|sensor|smart ?watch|device/],
  ['mobile', /mobile|\bios\b|android|flutter|phone/],
  ['web', /web ?(app|site|client)|browser|front[ -]?end|react|angular|\bvue\b|presentation layer|admin (panel|portal)/],
  ['service', /service|server|back[ -]?end|\bapi\b|logic|application layer|access layer|engine/]
];
function guessType(name){
  const n = name.toLowerCase();
  const exact = Object.keys(T).find(k => T[k][0].toLowerCase() === n || k === n);
  if (exact) return exact;
  const specific = GUESS.find(([type, re]) => type !== 'service' && re.test(n));
  if (specific) return specific[0];
  if (/(service|\bapi)$/.test(n)) return 'service';
  return GUESS.find(([, re]) => re.test(n))?.[0] || null;
}


function graphStructureProblem(graph, f, t){
  const edges = [...graph.edges, {from:f.id, to:t.id}];
  const all = [...graph.nodes, ...[f, t].filter(n => !graph.nodes.some(x => x.id === n.id))];
  const next = id => edges.filter(e => e.from === id).map(e => all.find(n => n.id === e.to)).filter(Boolean);
  for (const client of all.filter(n => CLIENTS.has(n.type))){
    const stack = next(client.id).filter(n => PASS.has(n.type)), seen = new Set();
    while (stack.length){
      const n = stack.pop();
      if (seen.has(n.id)) continue; seen.add(n.id);
      for (const m of next(n.id)){
        if (PRIVATE.has(m.type)) return `${client.name} could reach ${m.name} through ${n.name} with no code checking who is asking. Put a service or API gateway in between.`;
        if (PASS.has(m.type)) stack.push(m);
      }
    }
  }
  if (EDGE.has(f.type) && EDGE.has(t.type)){
    const stack = [t], seen = new Set();
    while (stack.length){
      const n = stack.pop();
      if (n.id === f.id) return `Requests would circle between ${f.name}, ${t.name} and back forever without reaching your application.`;
      if (seen.has(n.id)) continue; seen.add(n.id);
      stack.push(...next(n.id).filter(m => EDGE.has(m.type)));
    }
  }
  return null;
}
function whyNot(a, b){
  const [u, v] = T[a.type][2] <= T[b.type][2] ? [a, b] : [b, a];
  const U = u.type, V = v.type;
  if (CLIENTS.has(U) && CLIENTS.has(V)) return "User devices don't call each other like servers do. They talk through your backend.";
  if (CLIENTS.has(U) && PRIVATE.has(V)) return `${u.name} runs on a user's device, so it would have to carry the ${v.name} password. Put a service or API gateway in between.`;
  if (CLIENTS.has(U) && V === 'worker') return 'A background worker has no public address. Send the request to a service and let it queue the job.';
  if (U === 'dns') return `DNS resolves a domain to a public entry point. It does not send data to ${v.name}.`;
  if ((U === 'cdn' || U === 'waf') && DATA.has(V)) return `${u.name} handles web traffic over HTTP; it cannot speak directly to ${v.name}.`;
  if (U === 'gateway' && DATA.has(V)) return `The API gateway has no supported direct integration to ${v.name}. Put a service in between.`;
  if (U === 'lb' && DATA.has(V)) return `A load balancer forwards traffic. ${v.name} needs an appropriate internal setup.`;
  if (DATA.has(U) && DATA.has(V) && (U === 'cache' || V === 'cache')) return 'Use a service to read the data source and populate the cache.';
  if (DATA.has(U) && DATA.has(V)) return `Use a service, worker or supported integration to move data between ${u.name} and ${v.name}.`;
  if (U === 'worker' || V === 'worker') return 'A background worker normally receives asynchronous tasks through a queue.';
  return `There is no supported direct connection rule between ${u.name} and ${v.name}.`;
}
function checkConnection(graph, a, b){
  if (a.id === b.id) return {kind:'info', title:'Pick two different components', text:''};
  const blocked = [a, b].find(n => n.blocked);
  if (blocked) return {kind:'bad', title:`Not possible: ${blocked.name}`, text:blocked.blocked, culprit:blocked};
  const waiting = [a, b].find(n => !n.type);
  if (waiting) return {kind:'info', title:`${waiting.name} has no type yet`, text:waiting.pending ? 'Still checking it.' : 'Select it and choose what it behaves like.'};
  if (graph.edges.some(e => (e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id))) return {kind:'info', title:'Already connected', text:`${a.name} and ${b.name} already have a connection.`};
  const options = [[a, b], [b, a]].map(([f, t]) => ({f, t, r:RULES[f.type]?.[t.type]})).filter(o => o.r)
    .sort((x, y) => (!!x.r.special - !!y.r.special) || (T[x.f.type][2] - T[y.f.type][2]));
  let problem = null;
  for (const o of options){
    const p = graphStructureProblem(graph, o.f, o.t);
    if (!p) return {kind:'ok', ...o};
    problem ||= p;
  }
  return {kind:'bad', title:`Not possible: ${a.name} and ${b.name}`, text:problem || whyNot(a, b)};
}
function reviewDiagram(graph){
  const errors=[], warnings=[];
  const all = new Map(graph.nodes.map(n => [n.id, n]));
  const tested = {nodes:graph.nodes, edges:[]};
  const seen = new Set();
  for (const edge of graph.edges){
    const a=all.get(edge.from), b=all.get(edge.to);
    if (!a || !b){errors.push({code:'MISSING_NODE', message:'A connection references a missing component.'});continue;}
    if (!a.type || !b.type){errors.push({code:'UNCLASSIFIED', message:`Classify ${!a.type ? a.name : b.name} before validating its connections.`});continue;}
    if (a.blocked || b.blocked){errors.push({code:'BLOCKED',message:`${a.name} → ${b.name} includes a prohibited component.`});continue;}
    const key=[edge.from,edge.to].sort().join(':');
    if (seen.has(key)){errors.push({code:'DUPLICATE_EDGE', message:`${a.name} and ${b.name} have duplicate connections.`});continue;}
    seen.add(key);
    if (!RULES[a.type]?.[b.type]){errors.push({code:'UNSUPPORTED_CONNECTION', message:`${a.name} → ${b.name}: ${whyNot(a,b)}`});continue;}
    const p=graphStructureProblem(tested,a,b);
    if(p){errors.push({code:'ARCHITECTURE_RISK',message:p});continue;}
    tested.edges.push(edge);
  }
  for (const node of graph.nodes){
    if (!node.type) warnings.push({code:'UNCLASSIFIED',message:`${node.name} needs a component type.`});
    else if (!graph.edges.some(e=>e.from===node.id||e.to===node.id)) warnings.push({code:'ISOLATED', message:`${node.name} has no connections.`});
  }
  return {valid:errors.length===0,errors,warnings,summary:{nodes:graph.nodes.length,edges:graph.edges.length}};
}
return {T,CLIENTS,DATA,PRIVATE,PASS,EDGE,RULES,CLAIMS,GUESS,guessType,graphStructureProblem,whyNot,checkConnection,reviewDiagram};
});
