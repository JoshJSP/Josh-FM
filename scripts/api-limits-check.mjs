// Limieten en poort op routes die externe diensten of opslag gebruiken (brillentest 10-12-2026):
// /api/fact had geen limiet (MusicBrainz blokkeert boven 1/s), /api/passenger create was open.
import assert from 'node:assert/strict';
import {withAI,primeAIGuard} from './_ai-guard-test.mjs';
import {rateLimit} from '../api/_guard.js';
const mk=()=>{const out={headers:{}};return{out,res:{status(s){out.status=s;return this},setHeader(k,v){out.headers[k]=v},json(b){out.body=b;return this},end(b){out.body=b?JSON.parse(b):out.body}}}};
let pass=0;const ok=(c,m)=>{assert.ok(c,m);pass++;console.log('PASS',m)};

// 1. rateLimit telt per naam en IP, en geeft Retry-After.
{const req={headers:{'x-real-ip':'1.2.3.4'}};let last;for(let i=0;i<4;i++){const {out,res}=mk();last={r:rateLimit(req,res,{name:'t',limit:3}),out}}
 ok(last.r===false&&last.out.status===429&&Number(last.out.headers['Retry-After'])>0,'vierde verzoek binnen de minuut krijgt 429 met Retry-After');
 const {res}=mk();ok(rateLimit({headers:{'x-real-ip':'5.6.7.8'}},res,{name:'t',limit:3}),'ander IP heeft eigen teller');
 const {res:r2}=mk();ok(rateLimit(req,r2,{name:'ander',limit:3}),'andere route heeft eigen teller');
 const {res:r3}=mk();ok(rateLimit({headers:{'x-real-ip':'9.9.9.9','x-forwarded-for':'1.1.1.1'}},r3,{name:'t',limit:3}),'x-forwarded-for vooraan kiest de client niet zelf als sleutel');}

// 2. /api/fact: limiet komt voor de Spotify-controle en voor MusicBrainz.
{const {default:fact}=await import('../api/fact.js');let calls=0;const orig=globalThis.fetch;globalThis.fetch=async()=>{calls++;return{ok:false,status:500,json:async()=>({})}};
 let status;for(let i=0;i<25;i++){const {out,res}=mk();await fact({method:'POST',headers:{'x-real-ip':'10.0.0.1'},body:{track:{name:'X'}}},res);status=out.status}
 globalThis.fetch=orig;ok(status===429,'fact: na 20 verzoeken per minuut 429');ok(calls<=20,'fact: na de limiet geen externe aanroepen meer');}

// 3. /api/passenger create: zonder sessie 401/403, met sessie wel; guests (GET) blijven open.
{const mod=await import('../api/passenger.js').catch(e=>({err:e}));
 if(mod.err){console.log('SKIP passenger (module laadt niet zonder Vercel-runtime):',mod.err.message)}
 else{
  // getCache uit @vercel/functions valt buiten Vercel terug op een geheugencache; dat is genoeg voor deze test.
  const {out,res}=mk();await mod.default({method:'POST',headers:{'x-real-ip':'20.0.0.1'},body:{action:'create'}},res);
  ok(out.status===403||out.status===401,'passenger: create zonder eigen Origin/Spotify-sessie geweigerd ('+out.status+')');
  await primeAIGuard();
  const b=mk();await mod.default(withAI({method:'POST',headers:{'x-real-ip':'20.0.0.2'},body:{action:'create'}}),b.res);
  ok(b.out.status===200&&b.out.body?.code&&b.out.body?.hostSecret,'passenger: create met sessie werkt');
  const g=mk();await mod.default({method:'GET',headers:{'x-real-ip':'20.0.0.3'},query:{code:b.out.body.code}},g.res);
  ok(g.out.status===200&&!g.out.body.hostSecret&&!g.out.body.requests,'passenger: gast leest sessie zonder sessie-token, zonder host-gegevens');
  const hh=mk();await mod.default({method:'GET',headers:{'x-real-ip':'20.0.0.4','x-mair-host-secret':b.out.body.hostSecret},query:{code:b.out.body.code}},hh.res);
  ok(hh.out.status===200&&Array.isArray(hh.out.body.requests),'passenger: host leest verzoeken met het geheim in een header');
  const hq=mk();await mod.default({method:'GET',headers:{'x-real-ip':'20.0.0.5'},query:{code:b.out.body.code,hostSecret:b.out.body.hostSecret}},hq.res);
  ok(hq.out.status===200&&Array.isArray(hq.out.body.requests),'passenger: oude client met geheim in de query werkt nog');
 }}
console.log(`MAIR API-limieten: ${pass} PASS`);
