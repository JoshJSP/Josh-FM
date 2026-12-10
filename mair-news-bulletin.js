// MAIR News Bulletin — prepares an hourly NOS bulletin during music and airs it at a natural transition.
(()=>{
'use strict';
if(window.MAIRNewsBulletin)return;
const ENABLED='mair_news_enabled_v1',LAST_SLOT='mair_news_bulletin_last_slot_v1',LAST_TEXT='mair_news_bulletin_last_text_v1',GRACE_MINUTE=12,PREP_RETRY_MS=45000;
let prepared=null,preparing=null,airing=false,lastError='',lastAirAt=0,lastProvider='',attempts=0,lastPrepareAt=0,lastPartial=false,airFails=0;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const quiet=()=>{try{return !!window.MAIRStationPolicy?.quiet?.(localStorage.getItem('jfm_music_channel_v1')||'mix')}catch{return false}};
// 17-10-2026: om 15:00 bleef het stil. Het nieuws stond standaard uit ('1' nodig) en de schakelaar zat in een
// Instellingen-kaart die mair-profile.css verbergt, dus aanzetten kon niet. Nu volgt het nieuws de DJ-schakelaar;
// alleen een expliciete '0' zet het nog uit.
const enabled=()=>window.MAIR_DJ_ENABLED===true&&localStorage.getItem(ENABLED)!=='0'&&!quiet();
// Nepklok voor e2e (scripts/e2e/playback.e2e.mjs newsHour); in de app altijd de echte tijd.
const clock=()=>typeof window.__mairNewsClock==='function'?new Date(window.__mairNewsClock()):new Date();
const currentProfileId=()=>String(window.MAIRDJProfiles?.current?.id||window.MAIRCurrentDJ?.id||localStorage.getItem('mair_dj_profile_v1')||'josh');
const truth=()=>window.JFMPlaybackState?.get?.()||null;
// Het uurjournaal volgt de Nederlandse klok, ook als het toestel op een andere tijdzone staat.
const AMS=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Amsterdam',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function ams(date=clock()){const p=Object.fromEntries(AMS.formatToParts(new Date(date)).map(x=>[x.type,x.value]));return{date:`${p.year}-${p.month}-${p.day}`,hour:p.hour,minute:Number(p.minute)}}
function hourSlot(date=clock()){const a=ams(date);return`${a.date}T${a.hour}`}
function withinWindow(date=clock()){return ams(date).minute<=GRACE_MINUTE}
// Hierboven: voorbereiden mag alleen vlak na het hele uur. Uitzenden mag het hele uur door: valt het uur midden in een
// nummer, dan komt het nieuws na dat nummer, ook als dat pas na minuut 12 eindigt. Overslaan was de oude fout.
function due(){return !!prepared&&enabled()&&prepared.slot===hourSlot()&&!alreadyAired(prepared.slot)}
function alreadyAired(slot=hourSlot()){return localStorage.getItem(LAST_SLOT)===slot}
function safeText(x=''){return String(x||'').replace(/\s+/g,' ').trim()}
function fallbackText(items,source='NOS Nieuws'){const lines=items.slice(0,6).map((x,i)=>`${i===0?'Het belangrijkste nieuws':'Verder in het nieuws'}: ${safeText(x.title).replace(/[.!?]+$/,'')}.`);return[`Dit is MAIR Nieuws. De berichten komen van ${source}.`,...lines,'Dit was MAIR Nieuws. Je luistert naar MAIR.'].join(' ')}
function splitSegments(text,max=850){const sentences=safeText(text).match(/[^.!?]+[.!?]+|[^.!?]+$/g)||[safeText(text)],out=[];let cur='';for(const raw of sentences){const s=safeText(raw);if(!s)continue;if(cur&&`${cur} ${s}`.length>max){out.push(cur);cur=s}else cur=cur?`${cur} ${s}`:s}if(cur)out.push(cur);return out.flatMap(x=>x.length<=1100?[x]:[x.slice(0,1080).replace(/\s+\S*$/,'').trim(),x.slice(1080).trim()].filter(Boolean)).filter(Boolean)}
function sourceItems(){return window.MAIRLiveNews?.bulletinItems?.(6)||[]}
async function requestBulletin(items){const source=items[0]?.sourceLabel||'NOS Nieuws',r=await fetch('/api/news-bulletin',{method:'POST',signal:AbortSignal.timeout?.(25000),headers:{'Content-Type':'application/json'},body:JSON.stringify({items:items.map(x=>({title:x.title,summary:x.summary,source:x.source,publishedAt:x.publishedAt})),sourceLabel:source,time:clock().toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Amsterdam'})})}),d=await r.json().catch(()=>({}));if(!r.ok||!safeText(d?.text))throw Error(d?.detail||d?.error||`Nieuwsbulletin HTTP ${r.status}`);return{text:safeText(d.text),provider:d.provider||'unknown',fallback:!!d.fallback,source}}
// 20-10-2026 om 12:00 acht keer een nieuw journaal opgehaald en nooit gehoord. prepareSpeech gaat door de backoff van
// dj-audio-guard: na één mislukte DJ-stem weigert die 30 s tot 5 min elke stem, zonder TTS-verzoek. Het nieuws viel daarom
// steeds om en schreef dan een nieuw journaal. Nu: de tekst blijft het hele uur dezelfde (draft), en de stem gaat direct naar
// de TTS (JFMDJAudio.prepare) zonder die backoff. Voorbereiden mag ook met het scherm uit: dat is alleen netwerk.
let draft=null,bgRefused=0;
async function prepareSegment(segment){const raw=window.JFMDJAudio?.prepare;if(typeof raw==='function'){await raw(window.MAIRVoiceEngine?.speechText?.(segment)||segment,false,{breakId:'news'});return}if(typeof window.prepareSpeech!=='function')throw Error('MAIR Voice Engine is nog niet klaar');if(!await window.prepareSpeech(segment,false))throw Error(window.JFMDJAudio?.status?.error||'Nieuws-audio kon niet worden voorbereid')}
async function prepare(force=false){
 const now=clock(),slot=hourSlot(now);if(!enabled()||alreadyAired(slot)||!withinWindow(now))return null;if(prepared?.slot===slot)return prepared;if(preparing)return preparing;if(!force&&Date.now()-lastPrepareAt<PREP_RETRY_MS)return null;lastPrepareAt=Date.now();attempts++;
 preparing=(async()=>{try{// Zonder Spotify-token weigert de server elke TTS met 401 (spotify_token_missing, vlak na een herstart). Dat is wachten, geen mislukking.
 if(window.JFMAuth?.ensure&&!await window.JFMAuth.ensure().catch(()=>null)){lastError='Wacht op Spotify-token';attempts--;lastPrepareAt=Date.now()-PREP_RETRY_MS+10000;return null}
 let items,built;if(draft?.slot===slot)({items,built}=draft);else{await window.MAIRLiveNews?.refresh?.(false);items=sourceItems();if(items.length<3){await wait(2500);await window.MAIRLiveNews?.refresh?.(true);items=sourceItems()}if(items.length<3)throw Error('Te weinig verse NOS-berichten voor een betrouwbaar uurjournaal');try{built=await requestBulletin(items)}catch(e){built={text:fallbackText(items,items[0]?.sourceLabel||'NOS Nieuws'),provider:'client-deterministic-news',fallback:true,source:items[0]?.sourceLabel||'NOS Nieuws'};lastError=String(e?.message||e)}draft={slot,items,built}}// Direct na de jingle zegt de nieuwsstem "MAIRFM Nieuws" (Josh 24-11-2026), in plaats van "Dit is MAIR Nieuws".
 const segments=splitSegments(String(built.text).replace(/^Dit is MAIR Nieuws\.\s*/i,'MAIRFM Nieuws. '));if(!segments.length)throw Error('Nieuwsbulletin bevat geen uitspreekbare tekst');const profileId=currentProfileId();for(const segment of segments)await prepareSegment(segment);airFails=0;prepared={slot,text:built.text,segments,items,provider:built.provider,source:built.source,profileId,createdAt:Date.now(),fallback:built.fallback};lastProvider=built.provider;lastError='';lastPartial=false;emit('prepared');return prepared}catch(e){prepared=null;lastError=String(e?.message||e).slice(0,320);emit('prepare-failed');return null}finally{preparing=null}})();return preparing
}
function djHasPriority(){const d=window.MAIRDJ?.diagnostics?.()||{};return!!(window.MAIRDJ?.busy||d.busy||['HANDOFF','SPEAKING','RESTORING'].includes(d.phase)||d.phase==='ARMED'&&d.pendingAir)}
async function pauseMusic(uri){const p=window.JFMPlayback;if(!p)throw Error('MAIR playback-controller ontbreekt');const fn=typeof p.djPause==='function'?p.djPause.bind(p):p.pause?.bind(p);if(typeof fn!=='function')throw Error('MAIR kan muziek niet vasthouden voor nieuws');const ok=await fn(uri);if(!ok)throw Error(p?.health?.lastError||'Muziek pauzeren voor nieuws mislukt');return true}
async function resumeMusic(uri,rewind=true){const p=window.JFMPlayback;if(!p)throw Error('MAIR playback-controller ontbreekt');if(rewind&&typeof p.djRewind==='function')await p.djRewind(uri).catch(()=>false);const fn=typeof p.djResume==='function'?p.djResume.bind(p):p.resume?.bind(p);if(typeof fn!=='function')throw Error('MAIR kan muziek niet hervatten na nieuws');const ok=await fn(uri);if(!ok)throw Error(p?.health?.lastError||'Muziek hervatten na nieuws mislukt');return true}
function markAired(pack,{partial=false,background=false}={}){try{localStorage.setItem(LAST_SLOT,pack.slot);localStorage.setItem(LAST_TEXT,pack.text.slice(0,1800))}catch{/* opslag geblokkeerd: dan zonder opslag */}lastAirAt=Date.now();lastPartial=!!partial;lastProvider=pack.provider||lastProvider;prepared=null;try{window.dispatchEvent(new CustomEvent('mair:news-bulletin-aired',{detail:{slot:pack.slot,provider:pack.provider,source:pack.source,items:pack.items.length,partial:!!partial,background:!!background,at:lastAirAt}}))}catch{/* event versturen mislukt: alleen een melding, geen gevolg */}emit(partial?'partial':'aired')}
// Scherm uit: Spotify niet pauzeren. Hervatten na een pauze hangt in de achtergrond aan JS-timers die iOS afknijpt
// (15-10-2026: het volgende nummer startte niet meer). Daarom dan de muziek zachter, nieuws eroverheen, en terug.
// Weigert iOS het nieuwe geluid, dan gaat het volume meteen terug en blijft het nieuws staan voor de volgende wissel;
// na twee weigeringen wacht het tot het scherm weer aan gaat.
async function airDucked(pack,uri){const p=window.JFMPlayback;if(bgRefused>=2||typeof p?.djDuck!=='function')return false;airing=true;// voor de await: twee wissel-events tegelijk mogen niet allebei dempen
 if(!await p.djDuck().catch(()=>false)){airing=false;return false}let spoken=0,error='';try{for(const segment of pack.segments){await speakGuarded(segment);spoken++}markAired(pack,{background:true});return true}catch(e){error=String(e?.message||e).slice(0,320);lastError=error;if(spoken>0)markAired(pack,{partial:true,background:true});else bgRefused++;return false}finally{try{await p.djUnduck()}catch(e){window.MAIRRuntime?.caught?.('mair-news-bulletin.djUnduck',e)}// pauzeert iOS de Spotify-speler voor onze stem, dan hier weer aan: muziek gaat voor
 try{if(truth()?.isPlaying===false)await p.djResume?.(uri)}catch(e){window.MAIRRuntime?.caught?.('mair-news-bulletin.djResume',e)}airing=false;emit(error?'air-failed':'idle')}}
// Nooit stilte (autorit 20-10-2026: muziek viel stil op het uur, geen nieuws, 2 minuten niets). Elke stap die kan blijven
// hangen krijgt een harde grens: jingle 2 s, pauzeren 8 s, de stem moet binnen 8 s hoorbaar starten. Anders muziek weer aan.
const START_MS=8000,SEGMENT_MAX_MS=150000;
const IS_IOS=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(/Macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
const within=(promise,ms,why)=>Promise.race([Promise.resolve(promise),wait(ms).then(()=>{throw Error(why)})]);
const speakGuarded=segment=>window.MAIRVoiceEngine?.speakSafe?window.MAIRVoiceEngine.speakSafe(segment,{breakId:'news',label:'Nieuws-stem'}):window.speakText(segment,false).then(ok=>{if(!ok)throw Error(window.JFMDJAudio?.status?.error||'Nieuws-audio werd niet hoorbaar afgespeeld');return true});
// iPhone negeert het volume van de Spotify-speler in de pagina: zachter zetten doet daar niets en het nieuws speelde dwars
// door het nummer (autorit 20-10-2026). Op iOS dus altijd pauzeren, ook met het scherm uit; elders met scherm uit zachter.
const canDuck=()=>!IS_IOS&&typeof window.JFMPlayback?.djDuck==='function';
async function air(detail={}){
 const pack=prepared,now=clock(),lock=window.MAIRAudioTransitionLock;if(airing||!pack||pack.slot!==hourSlot(now)||alreadyAired(pack.slot)||djHasPriority()||lock?.breakId&&lock.breakId!=='news')return false;if(pack.profileId!==currentProfileId()){prepared=null;lastError='DJ-profiel wisselde na nieuwsvoorbereiding; bulletin wordt opnieuw voorbereid.';prepare(true).catch(()=>{});emit('profile-changed');return false}
 const t=truth(),uri=String(t?.uri||'');if(!uri||!t?.trackId)return false;if(document.visibilityState==='hidden'&&canDuck())return airDucked(pack,uri);airing=true;let paused=false,spoken=0,op=0,error='',pauseP=null;try{
  // De stem moet klaarliggen vóór de muziek stopt. Te oud (cache 12 min) of weg: nu ophalen terwijl de muziek nog speelt, max 8 s.
  await within(Promise.all(pack.segments.map(prepareSegment)),START_MS,'Nieuws-audio niet binnen 8 s klaar; muziek speelt door');
  op=window.JFMPlaybackState?.begin?.('dj-handoff',{expectedUri:uri,timeoutMs:180000})||0;paused=true;// vóór de await: hangt het pauzeren, dan zet finally de muziek toch weer aan
  pauseP=pauseMusic(uri);await within(pauseP,START_MS,'Muziek pauzeren voor nieuws duurde te lang');
  await within(window.MAIRImaging?.beforeBreak?.({phase:'top',show:window.JFMStationClock?.current?.()?.show||null,dj:'news'}),2000,'jingle').catch(()=>false);
  for(const segment of pack.segments){await speakGuarded(segment);spoken++}
  await resumeMusic(uri,true);paused=false;markAired(pack);return true}catch(e){error=String(e?.message||e).slice(0,320);lastError=error;if(spoken>0)markAired(pack,{partial:true});else if(++airFails>=2&&prepared===pack){prepared=null;emit('given-up')}return false}finally{if(paused){/* Een trage pauze loopt na de 8 s nog door en landde dan ná het hervatten: stil met het scherm uit (brillentest 10-12). Eerst laten afronden (max 15 s), dan pas hervatten. */if(pauseP)await within(Promise.resolve(pauseP).catch(()=>false),15000,'pauze rondde niet af').catch(()=>false);try{await within(resumeMusic(uri,false),10000,'hervatten duurde te lang')}catch(e){window.MAIRRuntime?.caught?.('mair-news-bulletin.resumeMusic',e);try{await within(window.jfmSpotifyPlayer?.resume?.(),5000,'speler hervatten duurde te lang')}catch(e2){window.MAIRRuntime?.caught?.('mair-news-bulletin.resume',e2)}}}try{if(op)window.JFMPlaybackState?.end?.(op,{error})}catch(e){window.MAIRRuntime?.caught?.('mair-news-bulletin.end',e)}airing=false;emit(error?'air-failed':'idle')}
}
function onNatural(detail={}){setTimeout(()=>{if(djHasPriority())return;air(detail).catch(()=>{})},120)}
function tick(){const now=clock(),slot=hourSlot(now);if(!enabled()){prepared=null;return}if(ams(now).minute>=55)window.MAIRLiveNews?.refresh?.(false).catch(()=>{});if(alreadyAired(slot))return;if(prepared&&prepared.slot!==slot){prepared=null;emit('expired')}if(withinWindow(now))prepare(false).catch(()=>{})}
function status(){return{version:'mair-news-bulletin-v4-never-silent',enabled:enabled(),due:due(),slot:hourSlot(),withinWindow:withinWindow(),alreadyAired:alreadyAired(),prepared:prepared?{slot:prepared.slot,createdAt:prepared.createdAt,segments:prepared.segments.length,items:prepared.items.length,provider:prepared.provider,source:prepared.source,profileId:prepared.profileId,fallback:prepared.fallback}:null,preparing:!!preparing,airing,lastError,lastAirAt,lastProvider,attempts,lastPartial,bgRefused}}
// Mislukkingen in het foutlog (Diagnostiek): dat overleeft herladen, dus na een rit zie je waarom het nieuws stil bleef.
function emit(reason='update'){if(['prepare-failed','air-failed','given-up'].includes(reason))window.MAIRRuntime?.record?.('news.'+reason,{error:lastError,slot:hourSlot(),background:document.visibilityState==='hidden'},'error');try{window.dispatchEvent(new CustomEvent('mair:news-bulletin',{detail:{...status(),reason}}))}catch{/* event versturen mislukt: alleen een melding, geen gevolg */}}
function boot(){tick();setInterval(tick,15000);window.addEventListener('jfm:natural-next-ready',e=>onNatural(e.detail||{}));// jfm:natural-next-ready komt alleen als Spotify aan het eind blijft hangen. Een gewone wissel is deze (dezelfde bron als de DJ).
 window.addEventListener('mair:track-transition',e=>{if(e.detail?.cause==='NATURAL_END')onNatural(e.detail)});window.addEventListener('jfm:clock-moment',e=>{if(e.detail?.phase==='top')setTimeout(()=>prepare(true).catch(()=>{}),500)});window.addEventListener('mair:news-setting',e=>{if(e.detail?.enabled)prepare(true).catch(()=>{});else prepared=null});window.addEventListener('pageshow',()=>setTimeout(tick,350));document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){bgRefused=0;setTimeout(tick,500)}})}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
window.MAIRNewsBulletin={version:'mair-news-bulletin-v4-never-silent',prepare,air,status,due,get prepared(){return prepared},get airing(){return airing}};
})();
