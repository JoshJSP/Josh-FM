import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const moduleSources=['dj-memory.js','radio-brain.js','dj-context-builder.js','dj-quality-gate.js'].map(name=>[name,fs.readFileSync(new URL(`../${name}`,import.meta.url),'utf8')]);
const source=fs.readFileSync(new URL('../mair-dj-v2.js',import.meta.url),'utf8');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

class FakeEventTarget{
  constructor(){this.listeners=new Map()}
  addEventListener(name,fn){if(!this.listeners.has(name))this.listeners.set(name,[]);this.listeners.get(name).push(fn)}
  removeEventListener(name,fn){const rows=this.listeners.get(name)||[],index=rows.indexOf(fn);if(index>=0)rows.splice(index,1)}
  dispatchEvent(event){for(const fn of this.listeners.get(event.type)||[])fn(event);return true}
}
class FakeCustomEvent{constructor(type,options={}){this.type=type;this.detail=options.detail}}
// Klok start vast op 10:30 en loopt echt door: zo kiest radio-brain nooit HOUR_OPENER/CLOSER omdat de test toevallig rond het hele uur draait.
const FIXED_START=Date.parse('2026-08-26T10:30:00Z'),REAL_START=Date.now();
class FixedDate extends Date{constructor(...args){super(...(args.length?args:['2026-08-26T10:30:00Z']))}static now(){return FIXED_START+Date.now()-REAL_START}}
function makeElement(extra={}){return{value:'',textContent:'',dataset:{},checked:false,addEventListener(){},querySelector(){return null},cloneNode(){return makeElement({...this})},replaceWith(){},...extra}}

function createHarness({speakSucceeds=true,speakDelay=0,hidden=false,sdkTransport=true,writerSucceeds=true,writerDelay=0,prepareDelay=0,prepareFailures=0,playerFailures=0,writerText='Dit is een voorbereide MAIR DJ-break.',writerTexts=null,factsEnabled=false,requestTrackId='',writerAttempts=null,ducking=true,backgroundDj=false}={}){
  const bus=new FakeEventTarget();
  const elements={talk:makeElement({value:'1'}),facts:makeElement({checked:factsEnabled}),talkValue:makeElement(),djBreakTime:makeElement(),djText:makeElement()};
  const document={readyState:'complete',visibilityState:hidden?'hidden':'visible',getElementById:id=>elements[id]||null,addEventListener(){}};
  const storage=new Map([['jfm_spotify_device_id','device-test']]);
  const localStorage={getItem:k=>storage.has(k)?storage.get(k):null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)},sessionStorage=localStorage;
  const remote={id:'A',uri:'spotify:track:A',playing:true,progress:4000};
  const metrics={volume:1,genericPause:0,genericResume:0,djPause:0,djResume:0,djRewind:0,djDuck:0,djUnduck:0,djMute:0,djUnmute:0,speak:0,speakAborted:0,playbackActions:0,prepare:0,prepareAborted:0,writerAborted:0,seekApi:0,begin:0,end:0,writer:0,queueCalls:0,playerCalls:0,requestConsume:0};
  let operation=null,expectedLive=true;
  const playbackTruth={
    get:()=>({trackId:remote.id,uri:remote.uri,isPlaying:remote.playing,expectedLive,operation}),
    begin:(type,data={})=>{metrics.begin++;operation={id:metrics.begin,type,...data};metrics.lastOperation={...operation};return operation.id},
    end:()=>{metrics.end++;operation=null},
    setExpectedLive:on=>{expectedLive=!!on},
  };
  const liveObject=()=>({item:{id:remote.id,uri:remote.uri,name:`Track ${remote.id}`,artists:[{name:'Artist'}],album:{release_date:'2026-01-01'}},is_playing:remote.playing,progress_ms:remote.progress,device:{id:'device-test',name:'Test device'}});
  const api=async path=>{
    if(path==='/me/player'){metrics.playerCalls++;if(playerFailures-->0)throw new Error('temporary Spotify context failure');return liveObject()}
    if(path==='/me/player/queue'){metrics.queueCalls++;return{queue:[{id:String.fromCharCode(remote.id.charCodeAt(0)+1),uri:`spotify:track:${String.fromCharCode(remote.id.charCodeAt(0)+1)}`,name:'Next',artists:[{name:'Artist'}],album:{release_date:'2026-01-01'}}]}}
    if(path.startsWith('/me/player/seek?')){metrics.seekApi++;remote.progress=0;return null}
    throw new Error(`Unexpected API call ${path}`);
  };
  const fetch=async(url,opt={})=>{if(url!=='/api/dj-writer')throw new Error(`Unexpected fetch ${url}`);metrics.writer++;if(!writerSucceeds)throw new Error('writer offline');if(writerDelay)await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,writerDelay);opt.signal?.addEventListener('abort',()=>{clearTimeout(timer);metrics.writerAborted++;reject(Object.assign(new Error('aborted'),{name:'AbortError'}))},{once:true})});const text=Array.isArray(writerTexts)?writerTexts[Math.min(metrics.writer-1,writerTexts.length-1)]:writerText;return{ok:true,status:200,json:async()=>({text,provider:'groq',model:'test-model',...(writerAttempts?{attempts:writerAttempts}:{})})}};
  const audioStatus={provider:'fish',model:'test-fish',voiceId:'voice',cacheSize:0,audioUnlocked:true,playbackMode:'html-audio'};
  const JFMDJAudio={status:audioStatus,unlock:async()=>true};
  // Vlag aan nabootsen (in de broncode blijft hij false): native shell met lopende keep-alive.
  if(backgroundDj)Object.assign(audioStatus,{nativeShell:true,keepAlive:{running:true}});
  const prepareSpeech=async(_text,_jingle,meta={})=>{metrics.prepare++;if(prepareDelay)await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,prepareDelay);meta.signal?.addEventListener('abort',()=>{clearTimeout(timer);metrics.prepareAborted++;reject(Object.assign(new Error('aborted'),{name:'AbortError'}))},{once:true})});if(prepareFailures-->0){audioStatus.error='temporary Fish Audio failure';return false}audioStatus.error='';audioStatus.cacheSize=1;return true};
  const speakText=async(_text,_jingle,meta={})=>{metrics.speak++;audioStatus.cacheSize=0;if(!speakSucceeds)return false;const startedAt=FixedDate.now();bus.dispatchEvent(new FakeCustomEvent('mair:dj-speaking',{detail:{active:true,breakId:String(meta.breakId||''),provider:'fish',route:'test-audio',playbackStartedAt:startedAt,success:true}}));if(speakDelay)await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,speakDelay),abort=()=>{clearTimeout(timer);metrics.speakAborted++;bus.dispatchEvent(new FakeCustomEvent('mair:dj-speaking',{detail:{active:false,breakId:String(meta.breakId||''),provider:'fish',route:'test-audio',playbackStartedAt:startedAt,playbackEndedAt:FixedDate.now(),success:false,error:'voice cancelled'}}));reject(Object.assign(new Error('voice cancelled'),{name:'AbortError'}))};if(meta.signal?.aborted)return abort();meta.signal?.addEventListener?.('abort',abort,{once:true})});bus.dispatchEvent(new FakeCustomEvent('mair:dj-speaking',{detail:{active:false,breakId:String(meta.breakId||''),provider:'fish',route:'test-audio',playbackStartedAt:startedAt,playbackEndedAt:FixedDate.now(),success:true}}));return true};
  const JFMPlayback={
    pause:async()=>{metrics.genericPause++;remote.playing=false;return true},
    resume:async()=>{metrics.genericResume++;remote.playing=true;return true},
    health:{lastError:''}
  };
  if(sdkTransport){
    JFMPlayback.djPause=async uri=>{assert.equal(uri,remote.uri);metrics.djPause++;remote.playing=false;return true};
    JFMPlayback.djResume=async uri=>{assert.equal(uri,remote.uri);metrics.djResume++;remote.playing=true;return true};
    JFMPlayback.djRewind=async uri=>{assert.equal(uri,remote.uri);metrics.djRewind++;remote.progress=0;return true};
    JFMPlayback.djMute=async()=>{metrics.djMute++;metrics.volume=0;return true};
    JFMPlayback.djUnmute=async()=>{metrics.djUnmute++;metrics.volume=1;return true};
  }
  // De echte transportlaag kan sinds de duckingwijziging het volume wegdraaien.
  // De muziek blijft daarbij spelen: remote.playing wordt bewust niet aangeraakt.
  if(ducking){
    JFMPlayback.djDuck=async()=>{metrics.djDuck++;metrics.volume=.06;return true};
    JFMPlayback.djUnduck=async()=>{metrics.djUnduck++;metrics.volume=1;return true};
  }
  const window={addEventListener:(...a)=>bus.addEventListener(...a),removeEventListener:(...a)=>bus.removeEventListener(...a),dispatchEvent:(...a)=>bus.dispatchEvent(...a),JFMPlaybackState:playbackTruth,JFMDJAudio,JFMPlayback,JFMSpotifySDK:{deviceId:'device-test'},MAIRDJProfiles:{current:{id:'josh',name:'Josh',role:'MAIR DJ'}},jfmIsRequest:t=>!!requestTrackId&&String(t?.id||'')===String(requestTrackId),JFMRequests:{consumeCurrentRequest:t=>{if(requestTrackId&&String(t?.id||'')===String(requestTrackId)){metrics.requestConsume++;return{requestId:'test-request',trackId:requestTrackId}}return null}}};
  const math=Object.create(Math);math.random=()=>0;
  const context={window,document,localStorage,sessionStorage,CustomEvent:FakeCustomEvent,api,fetch,prepareSpeech,speakText,setTimeout,clearTimeout,AbortController,Promise,Date:FixedDate,Math:math,console};
  Object.assign(window,{window,document,localStorage,sessionStorage,CustomEvent:FakeCustomEvent,api,fetch,prepareSpeech,speakText});Object.assign(context,window);
  vm.createContext(context);for(const[name,moduleSource]of moduleSources)vm.runInContext(moduleSource,context,{filename:name});vm.runInContext(backgroundDj?source.replace('const BACKGROUND_DJ=false','const BACKGROUND_DJ=true'):source,context,{filename:'mair-dj-v2.js'});
  const setTrack=(id,{playing=true,progress=4000}={})=>{remote.id=id;remote.uri=`spotify:track:${id}`;remote.playing=playing;remote.progress=progress};
  let transition=0;
  const natural=(ended,newId)=>{setTrack(newId);bus.dispatchEvent(new FakeCustomEvent('mair:track-transition',{detail:{id:`t${++transition}`,fromTrackId:ended,toTrackId:newId,cause:'NATURAL_END',source:'canonical'}}))};
  const changed=(previous,newId,sourceName='primary-next')=>{metrics.playbackActions++;setTrack(newId);bus.dispatchEvent(new FakeCustomEvent('mair:track-transition',{detail:{id:`t${++transition}`,fromTrackId:previous,toTrackId:newId,cause:sourceName.includes('prev')?'USER_PREVIOUS':'USER_NEXT',source:sourceName}}))};
  const setProfile=id=>{window.MAIRDJProfiles.current={id,name:id,role:'MAIR DJ'}};
  return{window,document,metrics,setTrack,setProfile,natural,changed,state:()=>window.MAIRDJ.state()};
}

async function prepareAutomaticDue(h){h.natural('A','B');await sleep(20);h.natural('B','C');await sleep(20);h.natural('C','D');await sleep(80);assert.equal(h.state().phase,'ARMED',`DJ should be fully prepared one song before air: ${JSON.stringify(h.state())}`)}

async function testSuccessfulAutomaticBreak(){
  const h=createHarness();await prepareAutomaticDue(h);const queuesBeforeAir=h.metrics.queueCalls;h.natural('D','E');await sleep(700);
  assert.equal(h.metrics.djPause,1,`successful break pauses the music exactly once: ${JSON.stringify(h.state())}`);
  assert.equal(h.metrics.djDuck,0,'de DJ praat nooit over lopende muziek heen');
  assert.equal(h.metrics.speak,1,'successful break speaks exactly once');
  assert.equal(h.metrics.djRewind,1,'na een geduckte break begint het nummer opnieuw, anders praat de DJ over het begin heen');
  assert.equal(h.metrics.djResume,1,'successful break resumes exactly once');assert.equal(h.metrics.djUnduck,0);
  assert.equal(h.metrics.djMute,1,'begintoon: muziek op 0 tot de pauze staat');assert.equal(h.metrics.djUnmute,1);assert.equal(h.metrics.volume,1,'na de break staat het volume terug');
  assert.equal(h.metrics.genericPause,0,'generic pause must not own DJ handoff');
  assert.equal(h.metrics.genericResume,0,'generic resume must not own DJ handoff');
  assert.equal(h.metrics.queueCalls,queuesBeforeAir,'critical on-air handoff must not fetch Spotify queue');
  assert.equal(h.state().transport,'sdk-first');assert.equal(h.state().played,1);assert.equal(h.state().missed,0);assert.equal(h.state().phase,'COUNTING');
}
async function testDuplicateNaturalEventCannotDoubleAir(){
  const h=createHarness();await prepareAutomaticDue(h);h.natural('D','E');h.natural('D','E');await sleep(700);
  assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.metrics.djResume,1);assert.equal(new Set(h.state().terminalBreaks.map(x=>x.breakId)).size,h.state().terminalBreaks.length,'ieder breakId bereikt exact één terminal state');assert.equal(h.state().terminalBreaks.filter(x=>x.status==='COMPLETED').length,1)
}
async function testVoiceFailureRestoresOnceAndNeverRetries(){
  const h=createHarness({speakSucceeds:false});await prepareAutomaticDue(h);h.natural('D','E');await sleep(800);const first={...h.metrics};
  assert.equal(first.djPause,1);assert.equal(first.speak,1);assert.equal(first.djResume,1,'failed voice resumes the music once');assert.equal(first.djRewind,0,'failed voice must not rewind before restore');assert.equal(first.djDuck,0);assert.equal(first.djMute,1);assert.equal(first.volume,1,'mislukte stem: volume terug van 0');assert.equal(h.state().missed,1);
  await sleep(1900);assert.equal(h.metrics.djDuck,first.djDuck);assert.equal(h.metrics.speak,first.speak);assert.equal(h.metrics.djUnduck,first.djUnduck)
}
// Stap 2 app-klaar: met BACKGROUND_DJ aan en het scherm uit zet de DJ de muziek zachter in plaats van te pauzeren.
// Mislukt de stem, dan moet de muziek gewoon weer op vol volume staan en nooit gepauzeerd zijn geweest.
async function testBackgroundDuckVoiceFailureRestoresFullVolume(){
  const h=createHarness({speakSucceeds:false,backgroundDj:true});await prepareAutomaticDue(h);h.document.visibilityState='hidden';h.natural('D','E');await sleep(800);
  assert.equal(h.metrics.djDuck,1,`scherm uit + vlag aan: zachter zetten: ${JSON.stringify(h.state())}`);assert.equal(h.metrics.speak,1);
  assert.equal(h.metrics.djPause,0,'met ducken wordt de muziek nooit gepauzeerd');assert.equal(h.metrics.genericPause,0);
  assert.ok(h.metrics.djUnduck>=1,'mislukte stem: volume terug');assert.equal(h.metrics.volume,1,'na een mislukte stem staat de muziek weer op vol volume');
  assert.equal(h.state().missed,1);assert.equal(h.state().played,0);
}
async function testBackgroundDuckSuccessRestoresFullVolume(){
  const h=createHarness({backgroundDj:true});await prepareAutomaticDue(h);h.document.visibilityState='hidden';h.natural('D','E');await sleep(800);
  assert.equal(h.metrics.djDuck,1);assert.equal(h.metrics.djPause,0);assert.equal(h.metrics.speak,1);assert.equal(h.metrics.volume,1);assert.equal(h.state().played,1);
}
async function testScreenOnKeepsPauseRouteEvenWithFlag(){
  const h=createHarness({backgroundDj:true});await prepareAutomaticDue(h);h.natural('D','E');await sleep(800);
  assert.equal(h.metrics.djDuck,0,'scherm aan: de oude pauzeroute blijft');assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.djResume,1);
}
async function testManualSkipCancelsPreparedBreakWithoutTouchingMusic(){
  const h=createHarness();h.window.MAIRDJ.armManual();await sleep(80);assert.equal(h.state().phase,'ARMED');h.changed('A','B','primary-next');await sleep(1900);
  assert.equal(h.metrics.djPause,0);assert.equal(h.metrics.speak,0);assert.equal(h.metrics.djResume,0);assert.equal(h.state().phase,'COUNTING');assert.equal(h.state().lastMissReason,'transition-user_next');assert.equal(h.state().terminalBreaks.at(-1).status,'ABORTED_USER_ACTION');assert.equal(new Set(h.state().terminalBreaks.map(x=>x.breakId)).size,h.state().terminalBreaks.length,'geen break heeft twee terminal states')
}
async function testBackgroundedBreakNeverPausesMusic(){
  const h=createHarness();await prepareAutomaticDue(h);h.document.visibilityState='hidden';h.natural('D','E');await sleep(600);
  assert.equal(h.metrics.djPause,0);assert.equal(h.metrics.speak,0);assert.equal(h.metrics.djResume,0);assert.equal(h.state().missed,1)
}
async function testManualDJAtNextNaturalTransition(){
  const h=createHarness();assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(80);assert.equal(h.state().phase,'ARMED');h.natural('A','B');await sleep(700);
  assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.metrics.djResume,1);assert.equal(h.state().played,1)
}
async function testDjButtonTogglesBreakAfterSong(){
  // Knop "DJ na dit nummer": tik = break bij de volgende overgang, nog een tik = annuleren. Muziek wordt nooit onderbroken.
  const h=createHarness();assert.equal(h.window.MAIRDJ.toggleManual(),true);await sleep(80);assert.equal(h.state().phase,'ARMED');assert.equal(h.metrics.djPause,0,'tikken mag de muziek niet stoppen');
  assert.equal(h.window.MAIRDJ.toggleManual(),true);assert.equal(h.state().pendingAir,false);assert.equal(h.state().phase,'COUNTING');h.natural('A','B');await sleep(700);assert.equal(h.metrics.speak,0,'geannuleerde break mag niet praten');
  assert.equal(h.window.MAIRDJ.toggleManual(),true);await sleep(80);assert.equal(h.state().phase,'ARMED');h.natural('B','C');await sleep(700);assert.equal(h.metrics.speak,1);assert.equal(h.state().played,1);assert.equal(h.state().pendingAir,false)
}
async function testWebApiFallbackStillWorks(){
  // ducking uit: deze test bewijst juist dat de oude pauzeroute over de Web API
  // nog werkt als de transportlaag niet kan ducken.
  const h=createHarness({sdkTransport:false,ducking:false});await prepareAutomaticDue(h);h.natural('D','E');await sleep(1300);
  assert.equal(h.metrics.genericPause,1,'fallback uses generic primary pause');assert.equal(h.metrics.genericResume,1,'fallback uses generic primary resume');assert.equal(h.metrics.speak,1);assert.equal(h.state().played,1);assert.equal(h.state().transport,'web-api-fallback')
}
async function testLateManualPreparationRebasesSafely(){
  const h=createHarness({writerDelay:180});assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(25);h.natural('A','B');await sleep(40);assert.equal(h.metrics.writerAborted,1,'oude writer hoort bij track A en wordt geannuleerd');assert.equal(h.metrics.djPause,0);await sleep(430);assert.equal(h.state().phase,'ARMED',`manual break should re-arm for B: ${JSON.stringify(h.state())}`);assert.equal(h.state().retries.prepareRebases,1);h.natural('B','C');await sleep(700);assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.state().played,1)
}
async function testLateAutomaticPreparationIsNotLost(){
  const h=createHarness({writerDelay:180});h.natural('A','B');await sleep(25);h.natural('B','C');await sleep(25);h.natural('C','D');await sleep(25);h.natural('D','E');await sleep(40);assert.equal(h.metrics.writerAborted,1,'oude automatische writer wordt bij de overgang geannuleerd');await sleep(430);assert.equal(h.state().phase,'ARMED',`automatic break should be prepared for E: ${JSON.stringify(h.state())}`);assert.equal(h.state().retries.prepareRebases,1);h.natural('E','F');await sleep(700);assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.state().played,1)
}
async function testWriterFailureUsesSafeDutchFallback(){
  const h=createHarness({writerSucceeds:false});await prepareAutomaticDue(h);assert.equal(h.state().writer.provider,'local-fallback');assert.match(h.state().writer.text,/MAIR/);assert.doesNotMatch(h.state().writer.text,/\bAI\b|Groq|Spotify API/i);h.natural('D','E');await sleep(700);assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.metrics.djResume,1);assert.equal(h.state().played,1)
}
// H-4. Spotify koos een andere volgende track dan de voorbereiding voorspelde.
// Of dat de break mag slopen hangt af van de tekst, niet van de voorspelling:
// een aankondiging van het verkeerde nummer is erger dan stilte, maar een
// station-ID of tijdmelding klopt nog gewoon en hoorde nooit te sneuvelen.
async function testChangedNextTrackDropsStaleCopyBeforePause(){
  const h=createHarness({writerText:'Straks hoor je Next van Artist, hier op MAIR.'});await prepareAutomaticDue(h);h.natural('D','X');await sleep(650);assert.equal(h.metrics.djPause,0);assert.equal(h.metrics.speak,0);assert.equal(h.metrics.djResume,0);assert.equal(h.state().missed,1);assert.match(h.state().lastMissReason,/break-missed/);assert.match(h.state().error,/volgende Spotify-track wijzigde/)
}
async function testChangedNextTrackKeepsIndependentCopy(){
  // Een feit over het nummer dat net speelde. Welke track Spotify daarna kiest
  // doet er voor die tekst niet toe, dus de break hoort gewoon te spelen.
  const h=createHarness({factsEnabled:true,writerText:'Track C staat op een release uit 2026. Nu gaat de muziek door.'});
  h.natural('A','B');await sleep(20);h.natural('B','C');await sleep(100);
  assert.equal(h.state().phase,'ARMED');assert.equal(h.state().brain.breakType,'TRACK_FACT');
  h.natural('C','X');await sleep(700);
  assert.equal(h.metrics.speak,1,'een break die de volgende track niet noemt blijft geldig en moet de lucht in');
  assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.djResume,1);assert.equal(h.state().played,1);assert.equal(h.state().missed,0)
}
async function testChangedVoiceProfileDropsPreparedBreakBeforePause(){
  const h=createHarness();await prepareAutomaticDue(h);h.setProfile('maya');h.natural('D','E');await sleep(650);assert.equal(h.metrics.djPause,0);assert.equal(h.metrics.speak,0);assert.equal(h.metrics.djResume,0);assert.equal(h.state().missed,1);assert.match(h.state().error,/DJ-profiel wijzigde/)
}
async function testStaleWriterResponseIsCancelled(){
  const h=createHarness({writerDelay:220});h.window.MAIRDJ.armManual();await sleep(30);h.changed('A','B');await sleep(300);assert.equal(h.metrics.writerAborted,1);assert.equal(h.metrics.prepare,0);assert.equal(h.metrics.djPause,0);assert.equal(h.state().prepared,null);assert.equal(h.state().phase,'COUNTING')
}
async function testStaleTTSResponseIsCancelled(){
  const h=createHarness({prepareDelay:220});h.window.MAIRDJ.armManual();await sleep(30);h.changed('A','B');await sleep(300);assert.equal(h.metrics.prepareAborted,1);assert.equal(h.metrics.djPause,0);assert.equal(h.state().prepared,null);assert.equal(h.state().phase,'COUNTING')
}
async function testUserOverrideDuringBreakWins(){
  const h=createHarness({speakDelay:350});await prepareAutomaticDue(h);h.natural('D','E');await sleep(260);h.changed('E','X');await sleep(700);assert.equal(h.metrics.djPause,1);assert.equal(h.metrics.speak,1);assert.equal(h.metrics.speakAborted,1);assert.equal(h.metrics.djResume,0,'DJ mag de door de gebruiker gekozen track niet vervangen');assert.equal(h.state().played,0);assert.equal(h.state().phase,'COUNTING');assert.equal(h.state().terminalBreaks.at(-1).status,'ABORTED_USER_ACTION')
}
async function testSkipCancelsVoiceAtRaceBoundaries(){
  for(const delay of [0,120,480]){const h=createHarness({speakDelay:650});await prepareAutomaticDue(h);h.natural('D','E');for(let i=0;i<30&&h.state().phase!=='SPEAKING';i++)await sleep(10);assert.equal(h.state().phase,'SPEAKING',`voice did not start for delay ${delay}`);if(delay)await sleep(delay);await h.window.MAIRDJ.cancelActive('USER_NEXT');h.changed('E',`X-${delay}`);await sleep(220);assert.equal(h.metrics.speak,1,`delay ${delay}: one voice started`);assert.equal(h.metrics.speakAborted,1,`delay ${delay}: active voice stopped once`);assert.equal(h.metrics.playbackActions,1,`delay ${delay}: exactly one playback action`);assert.equal(h.metrics.djResume,0,`delay ${delay}: no stale DJ resume`);assert.equal(h.state().played,0,`delay ${delay}: cancelled voice is not committed as aired`);assert.equal(h.state().terminalBreaks.at(-1).status,'ABORTED_USER_ACTION',`delay ${delay}: terminal cancel state`);assert.equal(new Set(h.state().terminalBreaks.map(x=>x.breakId)).size,h.state().terminalBreaks.length,`delay ${delay}: one terminal state per break`)}
}
async function testPauseIntentDuringBreakWins(){
  const h=createHarness({speakDelay:350});await prepareAutomaticDue(h);h.natural('D','E');await sleep(260);assert.equal(h.window.MAIRDJ.userOverride('PLAY_PAUSE'),true);await sleep(700);assert.equal(h.metrics.djResume,0,'een expliciete pauzeactie tijdens de DJ-break mag niet worden teruggedraaid');assert.equal(h.state().terminalBreaks.at(-1).reason,'user-override')
}
async function testMalformedWriterRegeneratesOnce(){
  const h=createHarness({writerTexts:['{"text":"Als AI gebruik ik metadata."}','Artist met Track D, en nu Artist met Next.']});await prepareAutomaticDue(h);assert.equal(h.metrics.writer,2,'malformed output gets exactly one regeneration');assert.equal(h.state().phase,'ARMED');assert.equal(h.state().quality.status,'PASS');assert.equal(h.state().memory.metrics.qualityRegenerations,1)
}
async function testTrustedMetadataFactAirsAndCommitsOnce(){
  const h=createHarness({factsEnabled:true,writerText:'Track C staat op een release uit 2026. Nu gaat de muziek door.'});h.natural('A','B');await sleep(20);h.natural('B','C');await sleep(100);assert.equal(h.state().phase,'ARMED');assert.equal(h.state().brain.breakType,'TRACK_FACT');h.natural('C','D');await sleep(700);assert.equal(h.state().played,1);assert.equal(h.state().memory.usedFacts,1,'fact ID is committed only after air')
}
async function testRequestMarkerConsumedOnlyAfterSuccessfulRequestAir(){
const success=createHarness({requestTrackId:'E',writerText:'Deze is aangevraagd: Artist met Track E.'});await prepareAutomaticDue(success);assert.equal(success.state().brain.breakType,'REQUEST','request must create explicit REQUEST break');assert.equal(success.metrics.requestConsume,0,'request marker must survive preparation');success.natural('D','E');await sleep(700);assert.equal(success.state().played,1);assert.equal(success.metrics.requestConsume,1,'successful REQUEST air consumes marker exactly once');

const failed=createHarness({requestTrackId:'E',speakSucceeds:false,writerText:'Deze is aangevraagd: Artist met Track E.'});await prepareAutomaticDue(failed);assert.equal(failed.state().brain.breakType,'REQUEST');failed.natural('D','E');await sleep(800);assert.equal(failed.state().played,0);assert.equal(failed.metrics.requestConsume,0,'failed REQUEST air must preserve marker');

const ordinary=createHarness();await prepareAutomaticDue(ordinary);ordinary.natural('D','E');await sleep(700);assert.equal(ordinary.state().played,1);assert.equal(ordinary.metrics.requestConsume,0,'ordinary completed break must not consume request marker')
}
async function testTransientSpotifyContextRetriesBeforeDroppingBreak(){
  const h=createHarness({playerFailures:2});assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(650);assert.equal(h.state().phase,'ARMED',`temporary Spotify context failures should heal: ${JSON.stringify(h.state())}`);assert.equal(h.state().retries.spotifyContext,2);assert.ok(h.metrics.writer>=1,'writer wordt pas na herstelde Spotify-context aangeroepen');h.natural('A','B');await sleep(700);assert.equal(h.state().played,1)
}
async function testTransientTTSPreparationRetriesOnce(){
  const h=createHarness({prepareFailures:1});assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(500);assert.equal(h.state().phase,'ARMED',`temporary TTS failure should heal: ${JSON.stringify(h.state())}`);assert.equal(h.metrics.prepare,2);assert.equal(h.state().retries.tts,1);h.natural('A','B');await sleep(700);assert.equal(h.state().played,1)
}
async function testTrackChangeCancelsSpotifyContextBackoff(){
  const h=createHarness({playerFailures:3});assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(40);h.changed('A','B');await sleep(500);assert.equal(h.metrics.writer,0,'cancelled context must never reach writer');assert.equal(h.metrics.djPause,0);assert.equal(h.state().phase,'COUNTING')
}
async function testBfcacheReloadAbortsPreparedBreak(){
  const h=createHarness({writerDelay:220});assert.equal(h.window.MAIRDJ.armManual(),true);await sleep(30);h.window.dispatchEvent({type:'pageshow',persisted:true});await sleep(320);assert.equal(h.metrics.writerAborted,1,'bfcache/reload moet de oude writer annuleren');assert.equal(h.metrics.djPause,0);assert.equal(h.state().prepared,null);assert.equal(h.state().terminalBreaks.at(-1).status,'ABORTED_RELOAD')
}
async function testCompleteVoiceCheckUsesOneAudibleBreakId(){
  const h=createHarness(),rows=await h.window.MAIRDJ.runVoiceCheck();
  assert.equal(rows.some(x=>x.status==='fail'),false,JSON.stringify(rows));
  const ids=new Set(rows.map(x=>x.breakId));assert.equal(ids.size,1,'alle Voice Check-stappen moeten exact één breakId gebruiken');
  const id=[...ids][0];assert.ok(id.includes('voice-check'));
  assert.equal(h.metrics.lastOperation?.correlationId,id,'Spotify handoff-operation moet dezelfde breakId dragen');
  for(const name of ['DJ Writer','Stem (TTS) generatie','Spotify pause bevestigd','DJ playback START bewezen','DJ playback END bewezen','Spotify resume bevestigd','Volgende playback-state gezond'])assert.ok(rows.some(x=>x.name===name&&x.status==='pass'),`${name} ontbreekt`);
  const handoff=h.state().lastHandoff;assert.equal(handoff.breakId,id);assert.ok(handoff.playbackStartedAt>0);assert.ok(handoff.playbackEndedAt>=handoff.playbackStartedAt);assert.ok(handoff.resumeAt>=handoff.playbackEndedAt);assert.equal(handoff.terminalStatus,'VOICE_CHECK_PASS')
}
// Valt Claude om en vangt Groq het op, dan was de break geslaagd en verdween de
// reden. Dat is de stilste manier waarop een verkeerd geconfigureerde aanbieder
// wegkomt: je ziet provider 'groq' en verder niets.
async function testUpstreamFallbackReasonStaysVisible(){
  const h=createHarness({
    writerText:'Dat was Track D, en nu door met Next van Artist hier op MAIR.',
    writerAttempts:[{provider:'claude',model:'claude-opus-5',status:400,error:'output_config: unexpected field'}],
  });
  await prepareAutomaticDue(h);
  const writer=h.state().writer;
  assert.equal(writer.provider,'groq','Groq hoort de break te hebben geschreven');
  assert.match(writer.upstream,/claude/,'de afgehaakte aanbieder hoort zichtbaar te blijven');
  assert.match(writer.upstream,/output_config/,'met de reden erbij, anders is de melding waardeloos');
  const clean=createHarness({writerText:'Dat was Track D, en nu door met Next van Artist hier op MAIR.'});
  await prepareAutomaticDue(clean);
  assert.equal(clean.state().writer.upstream,'','zonder afhakers hoort er geen ruis in de diagnostiek te staan');
}

// Kan de transportlaag niet ducken, dan mag de break niet sneuvelen: hij valt
// terug op de beproefde pauzeroute, inclusief terugspoelen omdat de track dan
// wel echt heeft stilgestaan.
async function testBreakFallsBackToPauseWhenDuckingIsUnavailable(){
  const h=createHarness({ducking:false});await prepareAutomaticDue(h);h.natural('D','E');await sleep(700);
  assert.equal(h.metrics.djDuck,0);
  assert.equal(h.metrics.djPause,1,'zonder ducking pauzeert de DJ zoals voorheen');
  assert.equal(h.metrics.djRewind,1,'de pauzeroute spoelt wel terug, want de track heeft stilgestaan');
  assert.equal(h.metrics.djResume,1);assert.equal(h.metrics.speak,1);assert.equal(h.state().played,1);assert.equal(h.state().missed,0);
}

// iPhone 25-11-2026: Safari gaf "The operation was aborted" toen iOS het audio-element onderbrak tijdens play().
// playBlob zag dat als annulering en sloeg Web Audio over: de DJ zei niks. Draait de echte playBlob uit debug-tts.js.
// Het uurnieuws duurt langer dan 45 s. Een vaste grens van 45 s kapte het laatste bericht af en zette de muziek terug (Josh, 26-11-2026).
async function testLongSpeechIsNotCutAt45Seconds(){
  const tts=fs.readFileSync(new URL('../debug-tts.js',import.meta.url),'utf8');
  assert.ok(!tts.includes('Math.min(45000'),'Web Audio-wachter volgt de echte lengte, geen vaste 45 s');
  assert.ok(tts.includes('mediaAudio.ondurationchange=()=>'),'HTML-audio-wachter schuift op naar de echte lengte');
  const start=tts.indexOf('mediaAudio.ondurationchange=()=>'),body=tts.slice(start,tts.indexOf('};',start)+2);
  let armed=0;const clearTimeout=()=>{},setTimeout=(fn,ms)=>{armed=ms;return 1},late=()=>{},mediaAudio={duration:95,currentTime:0};let timer;
  new Function('mediaAudio','clearTimeout','setTimeout','late','timer',body+';mediaAudio.ondurationchange()')(mediaAudio,clearTimeout,setTimeout,late,timer);
  assert.ok(armed>95000,'95 s nieuws krijgt meer dan 95 s, kreeg '+armed);
}
async function testIOSPlayInterruptFallsBackToWebAudio(){
  const tts=fs.readFileSync(new URL('../debug-tts.js',import.meta.url),'utf8'),start=tts.indexOf('async function playBlob('),end=tts.indexOf('\nfunction ',start);
  assert.ok(start>0,'playBlob staat in debug-tts.js');
  const make=new Function('IS_IOS','playWithMediaElement','playWithWebAudio',`let lastError='',voiceInFlight=null;const renderHealth=()=>{},applyAudioSession=()=>'auto',window={},cancelledError=r=>Object.assign(new Error(String(r||'aborted')),{name:'AbortError'});${tts.slice(start,end)};return{playBlob,get lastError(){return lastError}}`);
  const nativeAbort=()=>Object.assign(new Error('The operation was aborted.'),{name:'AbortError'});
  let web=0;const api=make(true,async()=>{throw nativeAbort()},async()=>{web++;return true});
  assert.equal(await api.playBlob({size:10},'Fish Audio',{signal:{aborted:false}}),true,'iOS-onderbreking valt terug op Web Audio');
  assert.equal(web,1,'Web Audio speelde de stem');
  web=0;const cancelled=make(true,async()=>{throw nativeAbort()},async()=>{web++;return true});
  await assert.rejects(()=>cancelled.playBlob({size:10},'Fish Audio',{signal:{aborted:true}}),/aborted/,'echte annulering stopt meteen');
  assert.equal(web,0,'na een echte annulering geen tweede route');
  const started=make(true,async()=>{throw Object.assign(nativeAbort(),{playbackStarted:true})},async()=>{web++;return true});
  await assert.rejects(()=>started.playBlob({size:10},'Fish Audio',{}),/aborted/,'gestarte stem wordt niet dubbel afgespeeld');
  assert.equal(web,0);
  // Autorit 11-12-2026: één stem tegelijk. Een tweede stem terwijl de eerste nog opstart valt af in plaats van erdoorheen te praten.
  let release,calls=0;const slow=make(true,()=>++calls===1?new Promise(r=>{release=r}):Promise.resolve(true),async()=>true),first=slow.playBlob({size:10},'DJ',{breakId:'a'});
  assert.equal(await slow.playBlob({size:10},'Nieuws',{breakId:'b'}),false,'tweede stem valt af zolang de eerste loopt');
  assert.match(slow.lastError,/andere stem/,'reden staat in de fout');
  release(true);assert.equal(await first,true,'eerste stem gaat gewoon door');
  assert.equal(await slow.playBlob({size:10},'Nieuws',{breakId:'b'}),true,'daarna mag de volgende stem weer');
  assert.ok(tts.includes("await within(djContext.resume().catch(()=>{}),1500);if(djContext.state!=='running')throw"),'Web Audio-route blijft niet hangen op een iOS-resume die nooit terugkomt');
}

const tests=[
  ['automatic break uses SDK-first critical path',testSuccessfulAutomaticBreak],
  ['duplicate natural event is idempotent',testDuplicateNaturalEventCannotDoubleAir],
  ['voice failure restores once without retry',testVoiceFailureRestoresOnceAndNeverRetries],
  ['manual skip cancels stale prepared break',testManualSkipCancelsPreparedBreakWithoutTouchingMusic],
  ['backgrounded break never pauses music',testBackgroundedBreakNeverPausesMusic],
  ['manual DJ airs on next natural transition',testManualDJAtNextNaturalTransition],
  ['DJ button: tap arms break after song, second tap cancels',testDjButtonTogglesBreakAfterSong],
  ['late manual preparation rebases without stale audio',testLateManualPreparationRebasesSafely],
  ['late automatic preparation is not silently lost',testLateAutomaticPreparationIsNotLost],
  ['generic primary transport remains fallback',testWebApiFallbackStillWorks],
  ['writer failure uses safe Dutch fallback',testWriterFailureUsesSafeDutchFallback],
  ['changed next track drops stale DJ copy before pause',testChangedNextTrackDropsStaleCopyBeforePause],
  ['changed next track keeps a break that never named it',testChangedNextTrackKeepsIndependentCopy],
  ['a break falls back to pausing when ducking is unavailable',testBreakFallsBackToPauseWhenDuckingIsUnavailable],
  ['a provider that dropped out stays visible in diagnostics',testUpstreamFallbackReasonStaysVisible],
  ['changed DJ profile drops prepared voice before pause',testChangedVoiceProfileDropsPreparedBreakBeforePause],
  ['stale writer response is cancelled on track change',testStaleWriterResponseIsCancelled],
  ['stale TTS response is cancelled on track change',testStaleTTSResponseIsCancelled],
  ['user override during DJ break wins over stale resume',testUserOverrideDuringBreakWins],
  ['skip cancels voice at beginning/middle/end with one playback action',testSkipCancelsVoiceAtRaceBoundaries],
  ['pause intent during DJ break suppresses automatic resume',testPauseIntentDuringBreakWins],
  ['malformed writer output regenerates exactly once',testMalformedWriterRegeneratesOnce],
  ['trusted Spotify metadata fact airs and commits once',testTrustedMetadataFactAirsAndCommitsOnce],
  ['request marker consumes only after successful REQUEST air',testRequestMarkerConsumedOnlyAfterSuccessfulRequestAir],
['transient Spotify context failure retries safely',testTransientSpotifyContextRetriesBeforeDroppingBreak],
  ['transient TTS preparation retries once',testTransientTTSPreparationRetriesOnce],
  ['track change cancels Spotify context backoff',testTrackChangeCancelsSpotifyContextBackoff],
  ['bfcache reload aborts old prepared break',testBfcacheReloadAbortsPreparedBreak],
  ['Complete Voice Check correlates real playback with one breakId',testCompleteVoiceCheckUsesOneAudibleBreakId],
  ['background DJ (flag on, screen off) ducks; failed voice restores full volume',testBackgroundDuckVoiceFailureRestoresFullVolume],
  ['background DJ (flag on, screen off) ducks and restores after a good break',testBackgroundDuckSuccessRestoresFullVolume],
  ['flag on but screen on keeps the pause route',testScreenOnKeepsPauseRouteEvenWithFlag],
  ['long speech (news) is not cut off at 45 seconds',testLongSpeechIsNotCutAt45Seconds],
  ['iOS play() interruption falls back to Web Audio instead of dropping the break',testIOSPlayInterruptFallsBackToWebAudio],
];
let passed=0;for(const[name,test]of tests){try{await test();passed++;console.log('PASS',name)}catch(e){console.error('FAIL',name,'—',e?.stack||e);process.exitCode=1}}
if(process.exitCode)process.exit(1);console.log(`MAIR DJ v3 behavioral simulation: ${passed}/${tests.length} PASS`);
