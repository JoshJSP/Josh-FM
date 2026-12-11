const voiceSelect=document.getElementById('voiceMode');
const info=document.getElementById('voiceInfo');
const FISH_VERSION='fish-audio-v7-mair-nl-safe';
const JFM_BUILD='audit-fish-v7-mair-nl';
const IS_IOS=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(/Macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
let selectedLanguage='nl';
const speechCache=new Map(),SPEECH_CACHE_TTL=12*60*1000,SPEECH_CACHE_MAX=8;
let lastError='',lastProvider='',lastModel='',lastVoiceId='',lastVoiceTitle='',lastLatency=0,lastAudibleTestAt=0,lastPlaybackMode='',lastPlaybackAt=0,activePlayback=null,speakStage='';

function currentProfile(){return window.MAIRDJProfiles?.current?.id||window.MAIRCurrentDJ?.id||localStorage.getItem('mair_dj_profile_v1')||'josh'}
function setDJLanguage(){selectedLanguage='nl';localStorage.setItem('jfm_dj_language','nl');window.JFMDJLanguage='nl';return'nl'}
window.JFMSetDJLanguage=setDJLanguage;setDJLanguage();
function currentHost(){return{voice:'DJ-stem',id:lastVoiceId||'',title:lastVoiceTitle||'MAIR DJ-stem',model:lastModel||'adaptive',slot:0,start:0,end:24}}
window.JFMCurrentDJHost=currentHost;
function setInfo(text,state=''){if(info){info.textContent=text;info.dataset.state=state}renderHealth()}

if(voiceSelect){voiceSelect.innerHTML='<option value="fish">Nederlandse MAIR DJ-stem</option>';voiceSelect.value='fish';voiceSelect.disabled=true;localStorage.setItem('jfm_voice_mode','fish')}
try{const s=JSON.parse(localStorage.getItem('jfm_settings')||'{}');s.voiceMode='fish';localStorage.setItem('jfm_settings',JSON.stringify(s))}catch{/* opslag geblokkeerd: dan zonder opslag */}
setInfo('De DJ-stem is Nederlands. Bij een storing wordt de break overgeslagen en blijft de muziek spelen.');

function normalizeSpeech(text){return String(text||'').trim().replace(/Josh\s*FM/gi,'MAIR FM').replace(/JoshFM/gi,'MAIR')}
function localizeKnownJingle(text){const s=normalizeSpeech(text),pairs=[['MAIR FM. Your music, your radio show.','MAIR FM. Jouw muziek, jouw radio.'],['You are listening to MAIR FM.','Je luistert naar MAIR FM.'],['This is MAIR FM.','Dit is MAIR FM.'],['Stay right here. More music is coming up next.','Blijf luisteren. Zo meteen hoor je meer muziek op MAIR.']];for(const[en,nl]of pairs)if(s===en||s===nl)return nl;return s}
window.JFMJingleText=(type='station')=>{const dict={station:['Dit is MAIR FM.','Je luistert naar MAIR FM.'],show:['MAIR FM. Jouw muziek, jouw radio.'],next:['Blijf luisteren. Zo meteen hoor je meer muziek op MAIR.']},a=dict[type]||dict.station;return a[Math.floor(Math.random()*a.length)]};

const AC=window.AudioContext||window.webkitAudioContext;
let djContext=AC?new AC():null,djGain=null,webAudioUnlocked=false,mediaUnlocked=false;
if(djContext){djGain=djContext.createGain();djGain.gain.value=1;djGain.connect(djContext.destination)}
// De stem volgt de MAIR-volumeschuif, net als Spotify. Op 7-10-2026 gemeten op 12%:
// de stem op vol volume stond ~10 dB boven de muziek, dus de DJ schreeuwde juist
// als je zacht luisterde. Zelfde factor op beide houdt de balans van 100% vast.
const voiceLevel=()=>{const v=Number(window.JFMPlayback?.volume);return Number.isFinite(v)?Math.max(0,Math.min(1,v)):1};
const MEDIA_START_MS=4000,WEB_AUDIO_PROOF_MS=1500;
// iPhone-proef (11-12-2026): Spotify houdt de audio vast en dan laat iOS de stem pas starten na een tik. Met
// navigator.audioSession.type='ambient' mengt MAIR zijn geluid met andere apps in plaats van het over te nemen, zodat Spotify
// hem niet meer blokkeert. Nadeel: de stil-schakelaar van de iPhone geldt dan ook voor de DJ. Daarom een schakelaar, standaard uit.
const IOS_AMBIENT_KEY='mair_ios_voice_ambient_v1';
function audioSessionWanted(){try{return localStorage.getItem(IOS_AMBIENT_KEY)==='1'?'ambient':'auto'}catch{return'auto'}}
function applyAudioSession(){try{const as=navigator.audioSession;if(!as||!('type'in as))return'niet ondersteund';const want=audioSessionWanted();if(as.type!==want)as.type=want;return String(as.type)}catch(e){return'fout: '+String(e?.message||e).slice(0,80)}}
function setAudioSessionAmbient(on){try{localStorage.setItem(IOS_AMBIENT_KEY,on?'1':'0')}catch{/* opslag geblokkeerd */}const r=applyAudioSession();try{window.MAIRRuntime?.record?.('voice.audio-session',{on:!!on,type:r},'info')}catch{/* alleen log */}return r}
applyAudioSession();
// Eén stem tegelijk: een tweede stem (DJ, nieuws, ritstart) wacht niet maar valt af. Twee stemmen door elkaar is erger dan één die mist.
let voiceInFlight=null;
const mediaAudio=new Audio();mediaAudio.preload='auto';mediaAudio.playsInline=true;mediaAudio.setAttribute('playsinline','');mediaAudio.volume=1;
const SILENT='data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQQAAACA';
async function primeMedia(){if(mediaUnlocked)return true;try{mediaAudio.src=SILENT;mediaAudio.currentTime=0;const p=mediaAudio.play();if(p?.then)await p;mediaAudio.pause();mediaAudio.removeAttribute('src');mediaAudio.load();mediaUnlocked=true;return true}catch{return false}}
const within=(p,ms)=>Promise.race([p,new Promise(r=>setTimeout(r,ms))]);// iOS: resume() of play() zonder tik komt soms nooit terug (nieuws 25-11-2026), dan niet blijven wachten
async function unlockAudio(){try{if(djContext?.state==='suspended')await within(djContext.resume(),1500);if(djContext){const b=djContext.createBuffer(1,1,24000),s=djContext.createBufferSource();s.buffer=b;s.connect(djGain);s.start(0)}webAudioUnlocked=!!djContext&&djContext.state==='running'}catch{webAudioUnlocked=false}await within(primeMedia().catch(()=>false),1500);renderHealth();return webAudioUnlocked||mediaUnlocked}
for(const ev of ['pointerdown','touchstart'])document.addEventListener(ev,()=>{unlockAudio().catch(()=>{})},{capture:true,passive:true});

// ---------------------------------------------------------------------------
// Keep-alive voor de Capacitor-app.
//
// iOS houdt een webpagina op de achtergrond alleen levend zolang er geluid uit
// die pagina zelf komt. De muziek komt uit de Spotify-app, dus vanuit iOS maakt
// MAIRFM geen geluid en mag de pagina slapen. Daarom zwijgt de DJ met het scherm
// uit. Een lus van echte stilte houdt de audiosessie open.
//
// Bewust smal gehouden:
// - alleen in de native shell. Safari en de PWA krijgen dit niet: Apple mag die
//   sessie opruimen, en een PWA die stil accu verbruikt zonder te werken is
//   erger dan niets.
// - gekoppeld aan expectedLive. Staat de radio uit, dan stopt de lus, ook als er
//   onderweg iets misgaat.
// - luistert bewust NIET naar mair:sleep. Juist dan moet hij doorlopen.
//
// Het fragment wordt hier gebouwd in plaats van als data-URI opgenomen: tien
// seconden 8-bits mono is 80 KB, en dat als base64 in de broncode zetten kost
// meer dan honderd kilobyte aan iedere bezoeker, ook aan de browsers die dit
// nooit gebruiken.
function silentWavUrl(seconds=10,rate=8000){
  const bytes=rate*seconds,buffer=new ArrayBuffer(44+bytes),view=new DataView(buffer);
  const ascii=(offset,text)=>{for(let i=0;i<text.length;i++)view.setUint8(offset+i,text.charCodeAt(i))};
  ascii(0,'RIFF');view.setUint32(4,36+bytes,true);ascii(8,'WAVEfmt ');view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);
  view.setUint32(28,rate,true);view.setUint16(32,1,true);view.setUint16(34,8,true);
  ascii(36,'data');view.setUint32(40,bytes,true);
  new Uint8Array(buffer,44).fill(128); // 128 is stilte bij 8-bits PCM zonder teken
  return URL.createObjectURL(new Blob([buffer],{type:'audio/wav'}));
}
const nativeShell=()=>{try{return !!window.Capacitor?.isNativePlatform?.()}catch{return false}};
let keepAliveAudio=null,keepAliveUrl='',keepAliveSince=0,keepAliveError='';
let keepAliveStopWanted=false;
function keepAliveStop(reason='expected-live-off'){
  keepAliveStopWanted=!!keepAliveStarting;// stop tijdens een lopende start: de start ruimt zelf op zodra play() klaar is
  if(!keepAliveAudio)return false;
  try{keepAliveAudio.pause();keepAliveAudio.removeAttribute('src');keepAliveAudio.load()}catch(e){keepAliveError=String(e?.message||e)}
  finally{keepAliveAudio=null;keepAliveSince=0;window.MAIRRuntime?.record?.('audio.keep-alive-stopped',{reason},'info')}
  return true;
}
// Eén start tegelijk: een tweede aanroep voordat play() klaar is maakte een tweede lus-Audio die keepAliveStop nooit stopte.
let keepAliveStarting=null;
function keepAliveStart(reason='expected-live'){
  if(keepAliveAudio)return Promise.resolve(true);
  if(!keepAliveStarting)keepAliveStarting=keepAliveStartOnce(reason).finally(()=>{keepAliveStarting=null});
  return keepAliveStarting;
}
async function keepAliveStartOnce(reason){
  if(keepAliveAudio)return true;
  keepAliveStopWanted=false;
  if(!nativeShell())return false;
  try{
    keepAliveUrl=keepAliveUrl||silentWavUrl(10);
    const audio=new Audio(keepAliveUrl);
    audio.loop=true;audio.playsInline=true;audio.setAttribute('playsinline','');audio.preload='auto';audio.volume=1;
    await audio.play();
    if(keepAliveStopWanted){keepAliveStopWanted=false;try{audio.pause();audio.removeAttribute('src');audio.load()}catch{/* al gestopt */}return false}
    keepAliveAudio=audio;keepAliveSince=Date.now();keepAliveError='';
    window.MAIRRuntime?.record?.('audio.keep-alive-started',{reason,seconds:10},'info');
    return true;
  }catch(e){
    keepAliveError=String(e?.message||e);
    // Mislukken mag nooit de muziek raken; het betekent alleen dat de DJ straks
    // zwijgt met het scherm uit, en dat hoort zichtbaar te zijn in de diagnostiek.
    window.MAIRRuntime?.record?.('audio.keep-alive-failed',{reason,error:keepAliveError},'warn');
    return false;
  }
}
window.addEventListener('jfm:playback-state',e=>{
  const live=!!e?.detail?.state?.expectedLive;
  if(live)keepAliveStart('expected-live').catch(()=>{});
  else keepAliveStop('expected-live-off');
});
// Aanname uit het ontwerp, eerst gemeten voordat er gedrag aan hangt: Capacitor
// laadt de app via server.url van een externe host, en dan is het niet
// vanzelfsprekend dat de brug is geinjecteerd. Faalt die aanname, dan is de
// keep-alive niet stuk maar nooit actief - precies het soort stille mislukking
// dat je pas na een rit ontdekt. Daarom staat de uitkomst in de tijdlijn.
window.MAIRRuntime?.record?.('audio.native-shell-probe',{
  hasCapacitor:(()=>{try{return !!window.Capacitor}catch{return false}})(),
  isNativePlatform:nativeShell(),
  platform:(()=>{try{return String(window.Capacitor?.getPlatform?.()||'web')}catch{return'web'}})(),
  keepAliveEligible:nativeShell()
},nativeShell()?'info':'warn');

function cacheKey(text,jingle,profile=currentProfile()){return`${profile}|${jingle?'j':'s'}|${String(text||'').trim()}`}
async function checkFishHealth(){try{const c=new AbortController(),timer=setTimeout(()=>c.abort(),8000);let r;try{r=await fetch(`/api/tts?djProfile=${encodeURIComponent(currentProfile())}`,{method:'GET',cache:'no-store',signal:c.signal})}finally{clearTimeout(timer)}const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d?.voice?.detail||d?.detail||d?.error||`HTTP ${r.status}`);lastVoiceId=d?.edge?.voice||d?.voiceId||d?.voice?.id||lastVoiceId;lastVoiceTitle=d?.edge?.voice||d?.voice?.title||lastVoiceTitle;lastModel=Array.isArray(d?.models)?d.models[0]||lastModel:lastModel;lastError='';lastProvider='fish';renderHealth();return d}catch(e){lastError=e?.name==='AbortError'?'Controle van de DJ-stem duurde te lang':String(e?.message||e);renderHealth();throw new Error(lastError)}}
async function fetchFish(text,jingle=false,meta={}){const started=performance.now(),profile=currentProfile(),c=new AbortController(),abort=()=>c.abort(meta?.signal?.reason||'cancelled'),timer=setTimeout(()=>c.abort('tts-timeout'),17000);if(meta?.signal){if(meta.signal.aborted)abort();else meta.signal.addEventListener('abort',abort,{once:true})}let r;try{r=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json','X-MAIR-Break-ID':String(meta?.breakId||'')},body:JSON.stringify({text:normalizeSpeech(text).slice(0,1200),jingle:!!jingle,djProfile:profile,breakId:String(meta?.breakId||'')}),signal:c.signal})}catch(e){if(e?.name==='AbortError'&&!meta?.signal?.aborted)throw new Error('De DJ-stem duurde te lang');throw e}finally{clearTimeout(timer);meta?.signal?.removeEventListener?.('abort',abort)}if(meta?.signal?.aborted)throw Object.assign(new Error('DJ-break geannuleerd'),{name:'AbortError'});if(!r.ok){let detail=`HTTP ${r.status}`;try{const d=await r.json();const attempts=Array.isArray(d?.attempts)?d.attempts.map(x=>`${x.model}: ${x.status}${x.detail?` ${x.detail}`:''}`).join(' | '):'';detail=attempts||d?.detail||d?.error||detail}catch{/* optionele waarde/uitbreiding niet beschikbaar: dan terugval */}throw new Error(detail)}const provider=r.headers.get('X-JoshFM-TTS')||'';if(provider&&provider!=='fish-audio'&&provider!=='edge')throw new Error(`Onverwachte TTS-provider: ${provider}`);lastVoiceId=r.headers.get('X-JoshFM-Voice')||lastVoiceId;lastModel=r.headers.get('X-JoshFM-Fish-Model')||(provider==='edge'?'edge':lastModel);lastLatency=Number(r.headers.get('X-JoshFM-TTS-MS')||Math.round(performance.now()-started));/* Ook het binnenhalen van de mp3 valt onder de 17 s: een body die blijft hangen hield anders de DJ-break vast. */const blob=await Promise.race([r.blob(),new Promise((_,fail)=>setTimeout(()=>{c.abort('tts-body-timeout');fail(new Error('De DJ-stem duurde te lang'))},Math.max(1000,17000-(performance.now()-started))))]);if(!blob.size)throw new Error('De DJ-stem gaf geen audio terug');const head=new Uint8Array(await blob.slice(0,3).arrayBuffer()),mp3=(head[0]===0x49&&head[1]===0x44&&head[2]===0x33)||(head[0]===0xff&&(head[1]&0xe0)===0xe0);if(!mp3)throw new Error('De DJ-stem gaf geen geldige MP3 terug');lastProvider='fish';lastError='';renderHealth();
  // Radiobewerking (EQ, compressie, vast niveau) tijdens het voorbereiden, zodat Edge en Fish even hard klinken. Bij een fout blijft de mp3.
  const polished=await(window.MAIRVoiceGain?.polish?.(blob)??blob);return{blob:polished,model:lastModel,voice:lastVoiceId,ms:lastLatency,profile:r.headers.get('X-MAIR-DJ')||profile}}
const cancelledError=reason=>Object.assign(new Error(String(reason||'DJ-audio geannuleerd')),{name:'AbortError'});
function notifyPlayback(meta,name,detail={}){try{meta?.[name]?.({breakId:String(meta?.breakId||''),provider:'fish',...detail})}catch{/* optionele waarde/uitbreiding niet beschikbaar: dan terugval */}}
async function playWithMediaElement(blob,label,meta={}){
  // Volume zit in de samples (zie mair-voice-gain.js): element-volume is op iPhone vast. Bij elke fout speelt de originele blob.
  const level=voiceLevel(),scaled=level<0.95?await within(Promise.resolve(window.MAIRVoiceGain?.scale?.(blob,level,djContext)??blob).catch(()=>blob),3000).then(x=>x||blob):blob,url=URL.createObjectURL(scaled);let playbackStartedAt=0,success=false,failure=null;
  try{
    await within(primeMedia().catch(()=>false),1500);if(meta.signal?.aborted)throw cancelledError(meta.signal.reason);
    mediaAudio.pause();mediaAudio.src=url;mediaAudio.currentTime=0;mediaAudio.volume=scaled===blob?level:1;
    // Autorit 10-12-2026: op de iPhone bleef play() hangen (geen fout, geen geluid) tot er op het scherm werd getikt. De muziek
    // stond dan stil voor niets. Na MEDIA_START_MS geven we deze route op; playBlob probeert dan Web Audio, en lukt dat ook niet
    // dan zet de break de muziek terug. Een tik binnen die tijd laat de stem gewoon starten.
    speakStage='afspelen (wacht op iOS)';const started=mediaAudio.play();let startTimer=0;
    const startedInTime=await Promise.race([Promise.resolve(started).then(()=>true),new Promise(r=>{startTimer=setTimeout(()=>r(false),MEDIA_START_MS)})]).finally(()=>clearTimeout(startTimer));
    if(!startedInTime){Promise.resolve(started).catch(()=>{});mediaAudio.pause();throw new Error(`iOS liet de stem niet starten (afspelen kwam na ${MEDIA_START_MS/1000} s niet op gang)`)}if(meta.signal?.aborted){mediaAudio.pause();throw cancelledError(meta.signal.reason)}playbackStartedAt=Date.now();lastPlaybackMode='html-audio';lastPlaybackAt=playbackStartedAt;
    setInfo(`${label} is on air ✓`,'onair');notifyPlayback(meta,'onPlaybackStart',{playbackStartedAt,route:'html-audio',success:true});
    await new Promise((resolve,reject)=>{let done=false;const finish=e=>{if(done)return;done=true;mediaAudio.onended=null;mediaAudio.onerror=null;mediaAudio.ondurationchange=null;mediaAudio.onpause=null;meta.signal?.removeEventListener?.('abort',cancel);clearTimeout(timer);if(activePlayback?.finish===finish)activePlayback=null;e?reject(e):resolve()},cancel=()=>{mediaAudio.pause();finish(cancelledError(meta.signal?.reason))};const late=()=>finish(new Error('Afspelen van de DJ-stem duurde te lang'));let timer=setTimeout(late,45000);mediaAudio.ondurationchange=()=>{const d=mediaAudio.duration;if(Number.isFinite(d)&&d>0){clearTimeout(timer);timer=setTimeout(late,Math.ceil((d-mediaAudio.currentTime)*1000)+3000)}};activePlayback={breakId:String(meta.breakId||''),finish,cancel};mediaAudio.onended=()=>finish();mediaAudio.onerror=()=>finish(new Error('De browser kon de DJ-stem niet afspelen'));mediaAudio.onpause=()=>{if(!mediaAudio.ended)finish(new Error('De stem werd onderbroken (iOS gaf de audio aan een andere app)'))};meta.signal?.addEventListener?.('abort',cancel,{once:true})});
    success=true;return true
  }catch(e){failure=e;if(playbackStartedAt)e.playbackStarted=true;throw e}
  finally{
    if(playbackStartedAt)notifyPlayback(meta,'onPlaybackEnd',{playbackStartedAt,playbackEndedAt:Date.now(),route:'html-audio',success,error:failure?String(failure?.message||failure):''});
    mediaAudio.pause();mediaAudio.removeAttribute('src');mediaAudio.load();URL.revokeObjectURL(url)
  }
}
async function playWithWebAudio(blob,label,meta={}){
  if(!djContext)throw new Error('Web Audio is niet beschikbaar');/* iOS kent ook 'interrupted' (andere app nam de audio): ook dan één keer proberen. */if(djContext.state!=='running')await within(djContext.resume().catch(()=>{}),1500);if(djContext.state!=='running')throw new Error('Web Audio staat stil (iOS gaf geen toestemming)');if(meta.signal?.aborted)throw cancelledError(meta.signal.reason);
  const arr=await blob.arrayBuffer(),buffer=await Promise.race([djContext.decodeAudioData(arr.slice(0)),new Promise((_,fail)=>{const t=setTimeout(()=>fail(new Error('Decoderen van de stem duurde te lang')),5000);meta.signal?.addEventListener?.('abort',()=>{clearTimeout(t);fail(cancelledError(meta.signal.reason))},{once:true})})]),source=djContext.createBufferSource();source.buffer=buffer;djGain.gain.value=voiceLevel();source.connect(djGain);
  // Een skip tijdens het decoderen kwam nog niet bij een luisteraar aan: nu alsnog afbreken.
  if(meta.signal?.aborted)throw cancelledError(meta.signal.reason);
  let playbackStartedAt=0,success=false,failure=null;
  try{
    await new Promise((resolve,reject)=>{let done=false;const finish=e=>{if(done)return;done=true;source.onended=null;meta.signal?.removeEventListener?.('abort',cancel);clearTimeout(timer);if(activePlayback?.finish===finish)activePlayback=null;e?reject(e):resolve()},cancel=()=>{try{source.stop()}catch{/* optionele waarde/uitbreiding niet beschikbaar: dan terugval */}finish(cancelledError(meta.signal?.reason))},timer=setTimeout(()=>{try{source.stop()}catch{/* optionele waarde/uitbreiding niet beschikbaar: dan terugval */}finish(new Error('Web Audio bleef hangen tijdens de DJ-break'))},Math.max(3000,Math.ceil((Number(buffer.duration)||0)*1000)+3000));activePlayback={breakId:String(meta.breakId||''),finish,cancel};source.onended=()=>finish();meta.signal?.addEventListener?.('abort',cancel,{once:true});try{const ct0=djContext.currentTime;source.start(0);
      // Autorit 11-12-2026: stem begon niet en praatte later door een andere stem en de muziek heen. Een context die 'running' zegt
      // maar stilstaat (iOS: andere app heeft de audio) speelt de stem pas af als hij later weer loopt, midden in iets anders.
      // Pas 'on air' als de klok echt loopt; staat hij na WEB_AUDIO_PROOF_MS stil, dan de bron meteen stoppen.
      const proofStart=Date.now(),proof=()=>{if(done)return;if(djContext.state==='running'&&djContext.currentTime>ct0+0.05){playbackStartedAt=Date.now();lastPlaybackMode='web-audio';lastPlaybackAt=playbackStartedAt;setInfo(`${label} is on air ✓`,'onair');notifyPlayback(meta,'onPlaybackStart',{playbackStartedAt,route:'web-audio',success:true});return}
        if(Date.now()-proofStart>=WEB_AUDIO_PROOF_MS){try{source.stop()}catch{/* al gestopt */}try{source.disconnect()}catch{/* al los */}finish(new Error('Web Audio stond stil (iOS liet de stem niet starten)'));return}setTimeout(proof,80)};proof()}catch(e){finish(e)}});
    success=true;return true
  }catch(e){failure=e;if(playbackStartedAt)e.playbackStarted=true;throw e}
  finally{if(playbackStartedAt)notifyPlayback(meta,'onPlaybackEnd',{playbackStartedAt,playbackEndedAt:Date.now(),route:'web-audio',success,error:failure?String(failure?.message||failure):''})}
}
// Alleen een echte annulering (ons signaal) stopt hier. Safari geeft ook een AbortError ("The operation was aborted") als iOS
// het audio-element onderbreekt tijdens play(); dan de tweede route proberen in plaats van de hele break te laten vallen (25-11-2026).
async function playBlob(blob,label='DJ-stem',meta={}){if(!blob?.size)return false;
  if(voiceInFlight&&Date.now()-voiceInFlight.at>180000){voiceInFlight.ctrl.abort('vastgelopen stem');voiceInFlight=null}// noodklep: nooit voorgoed op slot
  if(voiceInFlight){lastError=`${label} overgeslagen: er is al een andere stem aan het woord`;try{window.MAIRRuntime?.record?.('voice.overlap-blocked',{label,breakId:String(meta.breakId||''),busyWith:voiceInFlight.breakId},'warn')}catch{/* alleen log */}renderHealth();return false}
  // Eigen afbreekknop per stem: cancelPlayback stopt hiermee ook een stem die nog aan het opstarten is (wacht op iOS, decoderen).
  applyAudioSession();
  const ctrl=new AbortController(),own={breakId:String(meta.breakId||''),ctrl,at:Date.now()},follow=()=>ctrl.abort(meta.signal?.reason);if(meta.signal?.aborted)follow();else meta.signal?.addEventListener?.('abort',follow,{once:true});voiceInFlight=own;const m={...meta,signal:ctrl.signal};
  try{let firstError='';const paths=IS_IOS?[playWithMediaElement,playWithWebAudio]:[playWithWebAudio,playWithMediaElement];for(const fn of paths){if(ctrl.signal.aborted)throw cancelledError(ctrl.signal.reason);try{const ok=await fn(blob,label,m);if(ok){lastError='';renderHealth();return true}}catch(e){if(ctrl.signal.aborted||e?.playbackStarted)throw e;if(!firstError)firstError=String(e?.message||e)}}lastError=firstError||'Afspelen van de DJ-stem is mislukt';renderHealth();return false}
  finally{meta.signal?.removeEventListener?.('abort',follow);if(voiceInFlight===own)voiceInFlight=null}}
function pruneSpeechCache(){const cutoff=Date.now()-SPEECH_CACHE_TTL;for(const[k,v]of speechCache)if(Number(v?.at||0)<cutoff)speechCache.delete(k);while(speechCache.size>SPEECH_CACHE_MAX)speechCache.delete(speechCache.keys().next().value)}
async function prepareFish(text,jingle=false,meta={}){text=jingle?localizeKnownJingle(text):normalizeSpeech(text);if(meta?.signal?.aborted)throw Object.assign(new Error('DJ-break geannuleerd'),{name:'AbortError'});const key=cacheKey(text,jingle);pruneSpeechCache();const cached=speechCache.get(key);if(cached)return cached.promise;const promise=fetchFish(text,jingle,meta).catch(e=>{speechCache.delete(key);throw e});speechCache.set(key,{promise,at:Date.now(),breakId:String(meta?.breakId||'')});pruneSpeechCache();renderHealth();return promise}
async function fishAudio(text,jingle=false,meta={}){try{text=jingle?localizeKnownJingle(text):normalizeSpeech(text);if(meta.signal?.aborted)throw cancelledError(meta.signal.reason);setInfo('De DJ-stem wordt klaargemaakt…','preparing');const key=cacheKey(text,jingle);pruneSpeechCache();const pack=await(speechCache.get(key)?.promise||prepareFish(text,jingle,meta));speechCache.delete(key);speakStage=`afspelen (${djContext?.state||'geen context'})`;const ok=await playBlob(pack.blob,'DJ-stem',meta);if(!ok)throw new Error(lastError||'De DJ-stem kon niet worden afgespeeld');setInfo(`DJ-stem ✓ ${lastVoiceTitle?lastVoiceTitle+' · ':''}${pack.model||'model'} · ${pack.ms||0} ms`,'ready');return true}catch(e){lastError=String(e?.message||e).slice(0,320);if(e?.name!=='AbortError')setInfo(`DJ-stem mislukt: ${lastError}`,'error');return false}}
window.prepareSpeech=async(text='',jingle=false,meta={})=>{await unlockAudio();if(!String(text||'').trim()||meta?.signal?.aborted)return false;try{await prepareFish(text,jingle,meta);if(meta?.signal?.aborted)return false;setInfo('Nederlandse MAIR DJ-break staat klaar ✓','prepared');return true}catch(e){lastError=String(e?.message||e);if(!meta?.signal?.aborted)setInfo(`Voorbereiden van de DJ-stem mislukt: ${lastError}`,'error');return false}};
window.speakText=async function(text,jingle=false,meta={}){speakStage='ontgrendelen';await unlockAudio();speakStage='tts';if(!String(text||'').trim()||meta.signal?.aborted)return false;return fishAudio(text,jingle,meta)};
function cancelPlayback(reason='user-cancel',breakId=''){let stopped=false;for(const[k,v]of speechCache)if(!breakId||String(v?.breakId||'')===String(breakId)){speechCache.delete(k);stopped=true}if(activePlayback&&(!breakId||activePlayback.breakId===String(breakId))){activePlayback.cancel?.(reason);stopped=true}if(voiceInFlight&&(!breakId||voiceInFlight.breakId===String(breakId))){voiceInFlight.ctrl.abort(reason);stopped=true}return stopped}
window.JFMDJAudio={audioSession:{get ambient(){return audioSessionWanted()==='ambient'},get type(){try{return navigator.audioSession?String(navigator.audioSession.type):'niet ondersteund'}catch{return'onbekend'}},set:setAudioSessionAmbient},context:djContext,unlock:unlockAudio,health:checkFishHealth,prepare:prepareFish,cancel:cancelPlayback,keepAliveStart,keepAliveStop,getErrors:()=>lastError?[lastError]:[],get status(){return{provider:lastProvider,model:lastModel,voiceId:lastVoiceId,voiceTitle:lastVoiceTitle,latencyMs:lastLatency,error:lastError,cacheSize:speechCache.size,audioUnlocked:webAudioUnlocked||mediaUnlocked,webAudioUnlocked,mediaUnlocked,playbackMode:lastPlaybackMode,lastPlaybackAt,speakStage,activeBreakId:activePlayback?.breakId||'',build:JFM_BUILD,lastAudibleTestAt,djProfile:currentProfile(),nativeShell:nativeShell(),keepAlive:{running:!!keepAliveAudio,sinceMs:keepAliveSince?Date.now()-keepAliveSince:0,error:keepAliveError}}},version:FISH_VERSION,get language(){return selectedLanguage},get host(){return currentHost()}};window.JFMBuild=JFM_BUILD;

function installHealthCard(){if(document.getElementById('jfmHealthCard'))return;const settingsPane=document.getElementById('tab-settings');if(!settingsPane)return;const voiceCard=voiceSelect?.closest('.card'),card=document.createElement('article');card.className='card';card.id='jfmHealthCard';card.innerHTML='<div class="kicker">STATION HEALTH</div><div class="row between"><h3 style="margin:0">MAIR status</h3><span id="jfmHealthBadge" class="accent">CONTROLEREN</span></div><div id="jfmHealthRows" class="muted" style="margin-top:10px;line-height:1.7"></div><button id="jfmHealthRefresh" class="secondary" type="button">Controleer DJ-stem</button>';if(voiceCard?.nextSibling)settingsPane.insertBefore(card,voiceCard.nextSibling);else settingsPane.appendChild(card);document.getElementById('jfmHealthRefresh')?.addEventListener('click',async e=>{const b=e.currentTarget;b.disabled=true;b.textContent='Controleren…';try{await checkFishHealth()}catch(e){window.MAIRRuntime?.caught?.('debug-tts.checkFishHealth',e)}finally{b.disabled=false;b.textContent='Controleer DJ-stem';renderHealth()}});renderHealth()}
function renderHealth(){const rows=document.getElementById('jfmHealthRows'),badge=document.getElementById('jfmHealthBadge');if(!rows||!badge)return;const healthy=lastProvider==='fish'&&!lastError;badge.textContent=lastError?'FOUT':healthy?'KLAAR':'ONBEKEND';const safe=s=>String(s||'—').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));rows.innerHTML=`<div><b>Primaire stem:</b> Edge</div><div><b>Stem:</b> ${safe(lastVoiceTitle||lastVoiceId||'MAIR DJ-stem')}</div><div><b>Model:</b> ${safe(lastModel||'adaptive')}</div><div><b>TTS-latency:</b> ${lastLatency?`${lastLatency} ms`:'—'}</div><div><b>Audio ontgrendeld:</b> ${webAudioUnlocked||mediaUnlocked?'ja':'nog niet'}</div><div><b>Afspeelroute:</b> ${safe(lastPlaybackMode||'nog niet gebruikt')}</div><div><b>Voorbereide breaks:</b> ${speechCache.size}</div><div><b>Hoorbare test:</b> ${lastAudibleTestAt?`geslaagd ${new Date(lastAudibleTestAt).toLocaleTimeString('nl-NL',{hour:'2-digit',minute:'2-digit'})}`:'nog niet uitgevoerd'}</div><div><b>Build:</b> ${JFM_BUILD}</div>${lastError?`<div><b>Laatste fout:</b> ${safe(lastError)}</div>`:''}`}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',installHealthCard);else installHealthCard();// De health-kaart hoeft niet herschreven te worden terwijl het scherm uit staat; bij
// terugkeer naar de voorgrond wordt hij meteen bijgewerkt.
setInterval(()=>{if(!document.hidden)renderHealth()},3000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)renderHealth()});
const testButton=document.getElementById('testVoice');if(testButton)testButton.onclick=async()=>{testButton.disabled=true;const old=testButton.textContent;testButton.textContent='Luistertest bezig…';await unlockAudio();const text='Dit is MAIR. Als je deze stem hoort, werkt de Nederlandse DJ-stem goed.';let ok=false;try{const h=await checkFishHealth();setInfo(`DJ-stem verbonden ✓ ${h?.voice?.title||'MAIR DJ-stem'} · hoorbare test wordt afgespeeld…`,'checking');ok=await window.speakText(text,false);if(ok){lastAudibleTestAt=Date.now();setInfo(`✓ Stem hoorbaar getest — ${lastVoiceTitle||'De DJ-stem'} werkt via ${lastPlaybackMode||'audio'}.`,'ready')}else setInfo(`Test van de DJ-stem mislukt — ${lastError||'audio kon niet worden afgespeeld'}.`,'error')}catch(e){lastError=String(e?.message||e);setInfo(`Test van de DJ-stem mislukt — ${lastError}.`,'error')}finally{testButton.disabled=false;testButton.textContent=old;renderHealth()}return ok};
