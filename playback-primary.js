// MAIRFM primary playback controller — the only active owner of transport controls.
(()=>{
  if(window.__jfmPlaybackPrimaryInstalled)return;window.__jfmPlaybackPrimaryInstalled=true;
  const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));
  const DEVICE_KEY='jfm_spotify_device_id';
  const TRUTH_KEY='jfm_playback_truth_v1',TRACK_URI=/^spotify:track:[A-Za-z0-9]{22}$/;
  function readReloadIntent(){try{const x=JSON.parse(sessionStorage.getItem(TRUTH_KEY)||'{}'),age=Date.now()-Number(x.updatedAt||0);if(x.expectedLive&&TRACK_URI.test(String(x.uri||''))&&age>=0&&age<5*60*1000)return{uri:String(x.uri),trackId:String(x.trackId||''),progressMs:Math.max(0,Number(x.progressMs||0)),durationMs:Math.max(0,Number(x.durationMs||0)),deviceId:String(x.deviceId||''),updatedAt:Number(x.updatedAt||0)}}catch{/* sessionStorage-cache onleesbaar: dan geen herstelintentie */}return null}
  let reloadIntent=readReloadIntent(),reloadNeedsGesture=false,bound=false,busy=false,lastError='',recoveries=0,failures=0,deviceHandovers=0,reloadRestores=0,endGuardBusy=false,lastNaturalEnd='',recoveryFailures=0,recoveryCooldownUntil=0,startPending=false,resumeGuardTrackId='',resumeGuardAttempts=0,resumeGuardAdvancedId='',resumeGuardAdvances=0;
  // Een track die Spotify blijft melden als 'paused' kan eindeloos worden hervat zonder ooit
  // hoorbaar te worden. Tel opeenvolgende herstel-resumes per track, zodat de radio precies
  // een keer gecontroleerd door mag gaan in plaats van op hetzelfde nummer te blijven hangen.
  const RESUME_GUARD_LIMIT=2;
  function noteResumeAttempt(trackId){trackId=String(trackId||'');if(!trackId)return 0;if(resumeGuardTrackId!==trackId){resumeGuardTrackId=trackId;resumeGuardAttempts=0}return ++resumeGuardAttempts}
  function clearResumeGuard(trackId=''){trackId=String(trackId||'');if(!trackId)return;if(resumeGuardTrackId&&resumeGuardTrackId!==trackId){resumeGuardTrackId='';resumeGuardAttempts=0}if(resumeGuardAdvancedId&&resumeGuardAdvancedId!==trackId)resumeGuardAdvancedId=''}
  const info=(text,bad=false)=>{const q=$('queueInfo');if(q){q.textContent=text;q.style.color=bad?'#ffb4b4':''}};
  /* Een half losgekoppelde SDK-speler (iPhone-app na een trage opstart) beantwoordt getCurrentState/resume nooit. Elke Play-tik bleef dan in withBusy hangen en alle volgende tikken werden genegeerd (foutlog: busy=true, 17 tikken). Elke SDK-aanroep krijgt daarom een tijdslimiet; loopt die af, dan wordt de speler opnieuw opgebouwd. */
  const SDK_CALL_MS=6000,sdkWrapped=new WeakMap();
  const player=()=>{const p=window.jfmSpotifyPlayer;if(!p||typeof p.getCurrentState!=='function')return null;let w=sdkWrapped.get(p);if(!w){w=new Proxy(p,{get(t,k){const v=t[k];if(typeof v!=='function')return v;return(...a)=>{const r=v.apply(t,a);if(!r||typeof r.then!=='function')return r;let settled=false;const startedAt=Date.now();return Promise.race([r,new Promise((_,reject)=>{setTimeout(()=>{/* al beantwoord, of een timer die te vroeg afgaat (nep-klok in tests): geen echte time-out */if(settled||Date.now()-startedAt<SDK_CALL_MS-50)return;const e=Error('Spotify-speler reageert niet ('+String(k)+').');e.code='SDK_TIMEOUT';try{window.MAIRRuntime?.record?.('spotify.sdk-call-timeout',{call:String(k),ms:SDK_CALL_MS},'error')}catch{/* diagnose mag niet gooien */}if(window.jfmSpotifyPlayer===t)window.JFMSpotifySDK?.reconnect?.().catch?.(()=>{});reject(e)},SDK_CALL_MS)})]).finally(()=>{settled=true})}}});sdkWrapped.set(p,w)}return w};
  const sdkDeviceId=()=>String(window.JFMSpotifySDK?.deviceId||'').trim();
  const deviceId=()=>sdkDeviceId()||String(localStorage.getItem(DEVICE_KEY)||'').trim();
  const truth=()=>window.JFMPlaybackState||null;
  function markTransitionAction(type,detail={}){const payload={type,fromTrackId:String(detail.fromTrackId||truth()?.get?.()?.trackId||''),expectedTrackId:String(detail.expectedTrackId||''),source:String(detail.source||'playback-primary'),at:Date.now()};if(window.MAIRTransitionController?.mark)return window.MAIRTransitionController.mark(type,payload);try{window.dispatchEvent(new CustomEvent('jfm:transport-action',{detail:payload}))}catch{/* event-listener gooide: onschuldig */}return''}
  const transportIds=new Set(['start','play','next','prev']);
  const djOwnsTransport=()=>!!(window.JFMDJAuthoritative?.busy||window.JFMDJTransition?.busy||window.djBusy||truth()?.blocksRecovery?.());
  const backgrounded=()=>document.visibilityState==='hidden'||document.body?.getAttribute('data-mair-background')==='1';
  function showReloadPrompt(){reloadNeedsGesture=true;const artist=$('artist'),play=$('play');if(artist)artist.textContent='Tik op Play om na het vernieuwen verder te luisteren.';if(play)play.setAttribute('aria-label','Hervat MAIR na vernieuwen');info('Tik op Play om MAIR hoorbaar te hervatten.',true)}
  function clearReloadPrompt(){reloadNeedsGesture=false;try{$('play')?.setAttribute?.('aria-label','Afspelen of pauzeren')}catch{/* element/listener al weg */}}

  function activateNow(){try{player()?.activateElement?.()}catch(e){window.MAIRRuntime?.caught?.('playback-primary.activateNow',e)}}
  async function ensurePlayer(){for(let i=0;i<70;i++){const p=player();if(p)return p;await wait(120)}throw Error('MAIRFM-player is nog niet klaar. Koppel Spotify opnieuw of vernieuw de app.')}
  async function remote(){try{return await api('/me/player')}catch{return null}}
  async function freshDevice(){
    await ensurePlayer();let id='';
    if(window.JFMSpotifySDK?.ensureDevice)id=await window.JFMSpotifySDK.ensureDevice();
    id=String(id||sdkDeviceId()||deviceId()).trim();if(!id)throw Error('Spotify-device is niet beschikbaar.');
    if(localStorage.getItem(DEVICE_KEY)!==id)localStorage.setItem(DEVICE_KEY,id);syncVolumeToDevice(id);return id
  }
  // Volume. Auditpunt H-6, stap 1: MAIR had geen enkele eigen volumeregeling,
  // dus zachter zetten kon alleen via de systeemknoppen of de Spotify-app zelf.
  // De lokale speler regelt alleen dit apparaat; speelt MAIR op een speaker of
  // telefoon elders, dan doet de Web API het werk. Een nieuw apparaat begint
  // altijd op vol volume, dus de bewaarde stand wordt daar opnieuw gezet.
  // Volume mag nooit playback blokkeren: elke fout blijft binnen deze functies.
  const VOLUME_KEY='mair_volume_v1';
  const clampVolume=v=>Math.max(0,Math.min(1,Number(v)));
  // getItem geeft null als er niets staat, en Number(null) is 0 - niet NaN. Zonder
// de null-controle startte een vers toestel dus op stil.
let volume=(()=>{try{const raw=localStorage.getItem(VOLUME_KEY);if(raw===null||raw==='')return 1;const parsed=Number(raw);return Number.isFinite(parsed)?clampVolume(parsed):1}catch{return 1}})(),volumeDevice='',appliedVolume=1,ducked=false;
  function paintVolume(){const slider=$('volume'),label=$('volumeValue'),pct=Math.round(volume*100);if(slider&&document.activeElement!==slider)slider.value=String(pct);if(label)label.textContent=pct+'%';try{window.dispatchEvent(new CustomEvent('mair:volume',{detail:{volume}}))}catch{/* event-listener gooide: onschuldig */}}
  async function pushVolume(v){
    try{const p=player();if(p?.setVolume){await p.setVolume(v);appliedVolume=v;return true}}catch(e){window.MAIRRuntime?.caught?.('playback-primary.pushVolume',e)}
    const id=deviceId();
    await api('/me/player/volume?volume_percent='+Math.round(v*100)+(id?'&device_id='+encodeURIComponent(id):''),{method:'PUT'});
    appliedVolume=v;return true;
  }
  // Een harde sprong naar een vijfde van het volume klinkt onder een stem als een
  // storing, niet als radio. Zes stappen in ruim een kwart seconde is genoeg om
  // het als een bewuste beweging te laten klinken. De ramp draait alleen op de
  // lokale speler: via de Web API zou hij zes HTTP-calls kosten in een pad dat
  // een paar honderd milliseconden mag duren.
  async function rampVolume(target,{steps=6,gap=40}={}){
    const p=player();
    if(!p?.setVolume){try{await pushVolume(target);return true}catch{return false}}
    const from=appliedVolume;
    for(let i=1;i<=steps;i++){
      try{await p.setVolume(clampVolume(from+(target-from)*(i/steps)))}catch{return false}
      if(i<steps)await wait(gap);
    }
    appliedVolume=target;return true;
  }
  // Ducking voor de DJ-overgang. Bewust géén setVolume(): de stand van Josh moet
  // ongemoeid blijven, dit is tijdelijk. DUCK_RATIO is een fractie van zijn
  // volume, niet een absolute waarde, anders wordt zachtluisteren juist harder.
  const DUCK_RATIO=.06;
  async function djDuck(){
    if(ducked)return true;
    if(!player()?.setVolume&&!deviceId())return false;
    const ok=await rampVolume(clampVolume(volume*DUCK_RATIO));
    if(ok)ducked=true;
    else{try{await pushVolume(volume)}catch{/* terugzetten mislukt: de watchdog en de volgende unduck proberen opnieuw */}}// halverwege mislukte ramp: terug naar de stand van de luisteraar
    return ok;
  }
  // DJ-break: muziek op 0 tijdens de begintoon, tot de pauze staat. Zelfde 'ducked'-stand als djDuck,
  // dus djUnmute (= djUnduck) zet het volume van Josh terug, ook als de break mislukt.
  async function djMute(){
    if(ducked)return true;
    if(!player()?.setVolume&&!deviceId())return false;
    const ok=await rampVolume(0,{steps:2,gap:30});
    if(ok)ducked=true;
    else{try{await pushVolume(volume)}catch{/* terugzetten mislukt: de volgende unduck probeert opnieuw */}}
    return ok;
  }
  async function djUnduck(){
    if(!ducked)return true;
    let ok=await rampVolume(volume);
    // Eén directe herstelpoging als de ramp halverwege faalde: anders blijft de muziek op de tussenstand hangen.
    if(!ok){try{await pushVolume(volume);ok=true}catch{/* ook dit mislukte: loslaten, de volgende volume-actie herstelt */}}
    // Ook bij mislukking loslaten: blijven hangen op 'ducked' zou de muziek
    // permanent zacht houden en elke volgende unduck overslaan.
    ducked=false;
    return ok;
  }
  // Zacht uitfaden voor de slaaptimer. Verandert 'volume' (de stand van de luisteraar) niet; restoreVolume zet
  // het Spotify-volume na de pauze terug. Mislukken mag de pauze nooit tegenhouden.
  async function fadeOut(ms=8000){
    const p=player();if(!p?.setVolume)return false;
    const from=appliedVolume,steps=16;
    try{for(let i=1;i<=steps;i++){await p.setVolume(clampVolume(from*(1-i/steps)));if(i<steps)await wait(ms/steps)}appliedVolume=0;return true}catch{try{await pushVolume(volume)}catch{/* terugzetten mislukt: de volgende volume-actie herstelt */}return false}
  }
  // Zachte stap voor de lange slaaptimer-fade (mair-sleep.js). Zet alleen het Spotify-volume, nooit 'volume' (de stand van
  // de luisteraar), zodat restoreVolume altijd terug kan. Via de SDK is dit lokaal en kost het geen API-call; zonder SDK
  // gaat het via de Web API en wacht hij tijdens een rate-limit-wachttijd. Mislukken geeft false en stopt nooit de muziek.
  let fadeBackoffUntil=0;
  async function fadeTo(level,{smooth=false}={}){
    const v=clampVolume(level);if(!Number.isFinite(v)||ducked)return false;
    const sdk=!!player()?.setVolume;
    if(!sdk&&(Date.now()<fadeBackoffUntil||Number(window.JFMSpotifyApiBudget?.cooldownMs||0)>0))return false;
    try{if(smooth)return await rampVolume(v,{steps:12,gap:50});await pushVolume(v);return true}
    catch(e){const m=String(e?.message||e).match(/over\s+(\d+)\s*sec/i);if(m)fadeBackoffUntil=Date.now()+(Math.max(2,Number(m[1])||2))*1000+500;return false}
  }
  async function readVolume(){try{const p=player();if(typeof p?.getVolume!=='function')return null;const v=await p.getVolume();return Number.isFinite(Number(v))?Number(v):null}catch{return null}}
  async function restoreVolume({smooth=false}={}){
    try{if(smooth&&player()?.setVolume&&await rampVolume(volume,{steps:12,gap:50}))return true;await pushVolume(volume);return true}catch{return false}
  }
  async function setVolume(next){
    const v=clampVolume(next);if(!Number.isFinite(v))return false;
    volume=v;try{localStorage.setItem(VOLUME_KEY,String(v))}catch{/* opslag geblokkeerd: dan maar zonder opslag */}
    paintVolume();
    // Tijdens een DJ-break alleen het basisniveau onthouden; de speler staat
    // dan bewust zacht en mag daar niet uit worden geduwd.
    if(ducked)return true;
    try{await pushVolume(v);return true}catch(e){lastError=String(e?.message||e);return false}
  }
  function syncVolumeToDevice(id){if(!id||id===volumeDevice)return;volumeDevice=id;if(volume>=1)return;pushVolume(volume).catch(()=>{})}
  function bindVolume(){const slider=$('volume');if(!slider||slider.dataset.mairVolumeBound==='1')return;slider.dataset.mairVolumeBound='1';slider.value=String(Math.round(volume*100));slider.addEventListener('input',()=>{const label=$('volumeValue');if(label)label.textContent=Math.round(Number(slider.value)||0)+'%'});slider.addEventListener('change',()=>setVolume(Number(slider.value)/100));paintVolume()}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',bindVolume,{once:true});else bindVolume();

  async function transfer(id,play){await api('/me/player',{method:'PUT',body:{device_ids:[id],play:!!play}});await wait(220);return remote()}
  async function ensureActive({preserve=true}={}){const p=await ensurePlayer(),id=await freshDevice();let s=await remote();if(s?.device?.id!==id){s=await transfer(id,preserve&&!!s?.is_playing);deviceHandovers++}return{p,id,state:s}}
  async function restoreReloadPlayback(){
    const intent=reloadIntent;if(!intent)return null;const p=await ensurePlayer(),id=await freshDevice();let s=await remote(),elapsed=Math.max(0,Date.now()-intent.updatedAt),remaining=intent.durationMs?Math.max(0,intent.durationMs-intent.progressMs):Infinity,naturalAdvanceDue=remaining<=elapsed+3000;
    if(s?.is_playing&&s.item?.uri!==intent.uri&&naturalAdvanceDue){if(s.device?.id!==id){s=await transfer(id,true);deviceHandovers++}reloadIntent=null;return{p,id,state:s}}
    if(s?.device?.id!==id){await transfer(id,false);deviceHandovers++}
    const position=Math.min(Math.max(0,intent.progressMs+elapsed),Math.max(0,(intent.durationMs||Infinity)-1500));await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT',body:{uris:[intent.uri],position_ms:position}});
    s=await verify(x=>x.device?.id===id&&x.is_playing&&x.item?.uri===intent.uri,10);if(!s)throw Error('Spotify bevestigde de track na vernieuwen niet.');let local=false;for(let i=0;i<3&&!local;i++){try{await p.seek(position);await p.resume();local=!!(await verifySdk(x=>!x.paused&&sdkUri(x)===intent.uri&&Math.abs(Number(x.position||0)-position)<6000,8))}catch(e){window.MAIRRuntime?.caught?.('playback-primary.restoreReloadPlayback',e)}if(!local)await wait(180)}await wait(700);try{const stable=await p.getCurrentState();local=!!(stable&&!stable.paused&&sdkUri(stable)===intent.uri&&Math.abs(Number(stable.position||0)-position)<8000)}catch{local=false}if(!local){showReloadPrompt();const error=Error('De browser wacht op een tik om audio na vernieuwen te hervatten.');error.code='RELOAD_GESTURE';throw error}clearReloadPrompt();window.__jfmReloadContextUri=intent.uri;try{window.dispatchEvent(new CustomEvent('jfm:reload-context-restored',{detail:{uri:intent.uri}}))}catch{/* event-listener gooide: onschuldig */}reloadRestores++;reloadIntent=null;return{p,id,state:s}
  }
  async function verify(predicate,tries=10){for(let i=0;i<tries;i++){await wait(140+i*45);const s=await remote();if(s&&predicate(s))return s}return null}
  async function verifySdk(predicate,tries=8){const p=player();if(!p)return null;for(let i=0;i<tries;i++){try{const s=await p.getCurrentState();if(s&&predicate(s))return s}catch(e){if(e?.code==='SDK_TIMEOUT')return null;window.MAIRRuntime?.caught?.('playback-primary.verifySdk',e)}await wait(45+i*25)}return null}
  async function nudgeSdkPlayback(){if(await verifySdk(s=>!!s?.track_window?.current_track&&!s.paused,4))return true;try{await player()?.resume?.()}catch(e){note('sdk-nudge-failed',e)}return!!(await verifySdk(s=>!!s?.track_window?.current_track&&!s.paused,6))}
  const sdkUri=s=>String(s?.track_window?.current_track?.uri||'');
  // Een speler die voorbij de duur doorloopt maakt geen geluid meer, hoe hard hij
  // ook volhoudt dat hij speelt. Zonder deze controle zou de play-knop bij een
  // vastgelopen speler pauzeren in plaats van opnieuw te starten - precies het
  // tegenovergestelde van wat je dan wilt.
  const parkedPastEnd=(durationMs,positionMs)=>Number(durationMs||0)>0&&Number(positionMs||0)>=Number(durationMs);
  async function observedPlaying(){
    try{
      const sdk=await player()?.getCurrentState?.(),current=sdk?.track_window?.current_track;
      if(current){if(!sdk.paused&&parkedPastEnd(current.duration_ms,sdk.position))return false;return!sdk.paused}
    }catch(e){note('sdk-state-read-failed',e)}
    const s=await remote();if(s?.item)return!!s.is_playing&&!parkedPastEnd(s.item.duration_ms,s.progress_ms);
    const t=truth()?.get?.();if(t?.trackId||t?.uri)return!!t.isPlaying;
    return null
  }
  function setBusy(on){busy=!!on;const ready=!!player()&&!!deviceId();['play','next','prev','start'].forEach(id=>{const b=$(id);if(b)b.disabled=busy||!ready})}
  // Een tik terwijl er al een transportactie loopt deed niets en zei niets. Dat is de
  // meest waarschijnlijke verklaring voor "de vorige-knop doet soms niks": de watchdog
  // draait elke 5 seconden en zet busy. Nu krijgt de gebruiker in elk geval antwoord.
  // Vangnet: hangt er iets anders dan een SDK-aanroep (token, apparaat, fetch), dan bleef busy eeuwig aan en deed Play niks meer. Na BUSY_MAX_MS gaan de knoppen altijd weer vrij; een te laat klaar gekomen oude opdracht zet de busy van een nieuwe niet uit.
  const BUSY_MAX_MS=25000;let busyGen=0;
  async function withBusy(fn){if(busy){info('MAIRFM is nog met de vorige opdracht bezig. Probeer het zo opnieuw.');return false}const gen=++busyGen,startedAt=Date.now();setBusy(true);setTimeout(()=>{/* klaar, of een nep-klok in tests die te vroeg afgaat */if(busyGen!==gen||Date.now()-startedAt<BUSY_MAX_MS-50)return;busyGen++;try{window.MAIRRuntime?.record?.('playback.busy-timeout',{ms:BUSY_MAX_MS,lastError},'error')}catch{/* diagnose mag niet gooien */}setBusy(false)},BUSY_MAX_MS);try{return await fn()}finally{if(busyGen===gen){busyGen++;setBusy(false)}}}
  function ingest(s,source='primary'){if(!s)return;const confirmed=String(s?.device?.id||'').trim();if(confirmed&&localStorage.getItem(DEVICE_KEY)!==confirmed)localStorage.setItem(DEVICE_KEY,confirmed);clearResumeGuard(String(s?.item?.id||''));try{playback=s;renderPlayback(s)}catch(e){note('render-failed',e,{source})};try{truth()?.ingest?.(s,source)}catch(e){note('state-ingest-failed',e,{source})}}
  function rememberError(e,prefix){lastError=String(e?.message||e);failures++;note('action-failed',e,{prefix:String(prefix||'').slice(0,40)});try{truth()?.error?.(lastError)}catch(inner){note('truth-error-sink',inner)};info(prefix+lastError,true);return false}
  // Niet elke lege catch is fout - try{localStorage...}catch{} vangt een bekende,
  // onschuldige storing af. Maar een fout die gedrag verbergt hoort geregistreerd
  // te worden, anders blijft de ringbuffer leeg terwijl er wel iets misging. Dit
  // is bewust geen herstelpad: de aanroeper doet precies wat hij al deed.
  const note=(stage,error,extra={})=>{try{window.MAIRRuntime?.record?.('playback.'+stage,{module:'playback-primary',error:String(error?.message||error||'onbekend').slice(0,300),...extra},'warn')}catch{/* de logger zelf faalde: nooit afspelen blokkeren */}};
  function stationQueue(){try{return Array.isArray(queue)?queue.filter(t=>t?.uri):[]}catch{return[]}}
  function stationIndex(stateOrUri){const q=stationQueue(),uri=typeof stateOrUri==='string'?stateOrUri:stateOrUri?.item?.uri,id=typeof stateOrUri==='string'?'':stateOrUri?.item?.id;let i=uri?q.findIndex(t=>t?.uri===uri):-1;if(i<0&&id)i=q.findIndex(t=>t?.id===id);return i}
  // Speelt er iets dat niet in de radioset staat - een verzoek, of playback die is
  // afgedwaald - dan gaf deze functie een lijst van precies één track terug. Spotify
  // speelt die ene af en kiest daarna zelf verder, en omdat de volgende track dan ook
  // niet in de set staat, komt MAIR er nooit meer op terug. Gemeten op 23-09-2026: een
  // zender met 42 tracks in de wachtrij waarvan er drie op rij speelden die er geen van
  // alle in stonden; die had Spotify zelf gekozen. De set eraan plakken kost niets en
  // houdt de eigen programmering in beeld: eerst wat er nu speelt, dan de radio verder.
  function stationContext(uri,max=30){
    const q=stationQueue(),i=stationIndex(uri);
    if(i<0){
      if(!uri)return[];
      return [...new Set([uri,...q.slice(0,Math.max(0,max-1)).map(t=>t?.uri).filter(Boolean)])];
    }
    return [...new Set(q.slice(i,i+max).map(t=>t?.uri).filter(Boolean))]
  }
  function stationNeighbor(state,delta){const q=stationQueue(),i=stationIndex(state);if(i<0)return'';return q[i+delta]?.uri||''}
  // MAIR programmeert zijn eigen volgorde: mair-radio-sequencer.js spreidt de lijst,
  // bewaakt een herhaalvenster van 24 tracks en zet nooit twee nummers van dezelfde
  // artiest achter elkaar. Staat Spotify's eigen shuffle aan, dan gooit Spotify die hele
  // programmering weg. Gemeten op 23-09-2026: een zender met 41 tracks in de wachtrij en
  // een herhaalvenster van 24 speelde in twintig minuten vier unieke nummers, steeds
  // opnieuw. Een radiozender bepaalt zijn eigen volgorde, dus zet hem uit bij het starten.
  // Mislukken mag nooit het starten blokkeren; dan klinkt de volgorde alleen minder goed.
  async function disableSpotifyShuffle(id){
    try{await api('/me/player/shuffle?state=false'+(id?'&device_id='+encodeURIComponent(id):''),{method:'PUT'})}
    catch(e){note('shuffle-off-failed',e,{deviceId:id?'[present]':''})}
  }
  async function playContextDirect(uri,id,source='primary-uri'){
    const uris=stationContext(uri);if(!uris.length)throw Error('De track staat niet meer in de MAIRFM-radioset.');
    await disableSpotifyShuffle(id);
    await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT',body:{uris,position_ms:0}});
    const s=await verify(x=>x.device?.id===id&&x.is_playing&&uris.includes(x.item?.uri),10);if(!s)throw Error('Spotify bevestigde geen afspeelbare track uit de radioset.');
    await nudgeSdkPlayback();ingest(s,source);truth()?.setExpectedLive?.(true,'play-track');return s
  }
  // Spotify kent een vers SDK-device soms nog niet (404 Device not found). De retry zat
  // alleen op de Start-knop; play, en hervatten zonder track, liepen ook via deze functie
  // en strandden dan op 'Nog niets op de radio'. Nu krijgt elke start de retry.
  async function startDirect(){
    try{return await startOnce()}catch(e){if(!/device not found/i.test(String(e?.message||e))||!window.JFMSpotifySDK?.reconnect)throw e;note('start-device-not-found',e);await window.JFMSpotifySDK.reconnect();return await startOnce()}
  }
  async function startOnce(){
    const id=await freshDevice();let before=await remote();
    if(before?.device?.id!==id)before=await transfer(id,false);else if(before?.is_playing){await api('/me/player/pause?device_id='+encodeURIComponent(id),{method:'PUT'});await verify(x=>x.device?.id===id&&!x.is_playing,6)}
    if(!Array.isArray(queue)||!queue.length){info('Radioset wordt gemaakt…');await buildSet()}
    const uris=(queue||[]).slice(0,30).map(x=>x?.uri).filter(Boolean);if(!uris.length)throw Error('Geen afspeelbare nummers in de radioset.');
    // De jingle mag het starten van muziek nooit ophouden. Fish Audio kan traag of
    // onbereikbaar zijn en stond hier vóór de eerste play-call; een stille TTS
    // vertraagde daardoor de hele start. Nu vuurt hij los en loopt hij desnoods
    // over de intro heen, met de muziek geduckt zodat hij niet door het nummer heen praat.
    if($('jingles')?.checked&&typeof speakText==='function'){Promise.resolve().then(async()=>{await wait(700);await djDuck();try{/* Hangt de stem (iOS play()), dan na 20 s toch terug naar vol volume. */await Promise.race([speakText('MAIRFM. Jouw muziek, jouw radio.',true),wait(20000)])}finally{await djUnduck()}}).catch(()=>djUnduck())}
    info('Muziek wordt gestart…');await disableSpotifyShuffle(id);await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT',body:{uris,position_ms:0}});
    const s=await verify(x=>x.device?.id===id&&x.is_playing&&!!x.item?.id);if(!s)throw Error('Spotify bevestigde het starten niet.');await nudgeSdkPlayback();
    try{session=[];lastTrackId=null;renderHistory();scheduleTalk();startPolling()}catch(e){window.MAIRRuntime?.caught?.('playback-primary.uris',e)};ingest(s,'primary-start');truth()?.setExpectedLive?.(true,'radio-live');recoveryFailures=0;recoveryCooldownUntil=0;info(`MAIRFM is live · ${queue.length} tracks klaar.`);return true
  }
  async function start(){
    activateNow();
    if(busy||djOwnsTransport()){
      if(startPending)return false;
      startPending=true;info('Start wordt klaargezet…');
      try{for(let i=0;i<24&&(busy||djOwnsTransport());i++)await wait(150)}finally{startPending=false}
      if(busy||djOwnsTransport()){info('MAIRFM is nog bezig. Tik Start nog een keer.',true);return false}
    }
    return withBusy(async()=>{try{return await startDirect()}catch(e){truth()?.setExpectedLive?.(false,'start-failed');return rememberError(e,'Starten lukte niet: ')}})
  }

  async function pauseDirect(){
    const{p,id,state}=await ensureActive(),wasExpected=!!truth()?.get?.()?.expectedLive;
    let sdk=null;try{sdk=await p.getCurrentState()}catch(e){window.MAIRRuntime?.caught?.('playback-primary.pauseDirect',e)}
    const playing=sdk?.track_window?.current_track?!sdk.paused:(state?.item?!!state.is_playing:!!truth()?.get?.()?.isPlaying);
    if(!playing){truth()?.setExpectedLive?.(false,'pause');return true}
    truth()?.setExpectedLive?.(false,'pause');
    try{
      let local=false;try{await p.pause();local=!!(await verifySdk(x=>x.paused,8))}catch(e){note('sdk-pause-fallback',e)}
      let s=await verify(x=>x.device?.id===id&&!x.is_playing,3);
      if(!local&&!s){await api('/me/player/pause?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&!x.is_playing,8)}
      if(!local&&!s)throw Error('Spotify bevestigde pauzeren niet.');if(s)ingest(s,'primary-pause');info('MAIRFM staat gepauzeerd.');return true
    }catch(e){truth()?.setExpectedLive?.(wasExpected,'pause-failed');throw e}
  }
  async function resumeDirect(){
    const{p,id,state}=await ensureActive();let sdk=null;try{sdk=await p.getCurrentState()}catch(e){window.MAIRRuntime?.caught?.('playback-primary.resumeDirect',e)}
    const hasTrack=!!(state?.item||sdk?.track_window?.current_track||truth()?.get?.()?.trackId),playing=sdk?.track_window?.current_track?!sdk.paused:(state?.item?!!state.is_playing:!!truth()?.get?.()?.isPlaying);
    if(playing){if(state)ingest(state,'primary-resume-already');truth()?.setExpectedLive?.(true,'resume');recoveryFailures=0;recoveryCooldownUntil=0;info('MAIRFM speelt.');return true}
    if(!hasTrack){truth()?.setExpectedLive?.(true,'restart-empty');return startDirect()}
    truth()?.setExpectedLive?.(true,'resume');let local=false;try{await p.resume();local=!!(await verifySdk(x=>!x.paused,8))}catch(e){note('sdk-resume-fallback',e)}
    let s=await verify(x=>x.device?.id===id&&x.is_playing,3);if(!local&&!s){await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&x.is_playing,8)}
    if(!local&&!s)throw Error('Spotify bevestigde hervatten niet.');if(s)ingest(s,'primary-resume');recoveryFailures=0;recoveryCooldownUntil=0;info('MAIRFM speelt.');return true
  }
  async function playPause(){activateNow();/* Autorit 10-12-2026: muziek stond op pauze voor de DJ, maar iOS liet de stem pas starten na een tik. Play betekende dan 'ga door', niet 'pauze': de tik geeft iOS toestemming, de break loopt door en de muziek komt daarna vanzelf terug. Alleen als de stem echt klinkt (of de muziek nog speelt) is de knop een pauze. */if(window.MAIRDJ?.busy){let phase='',music=false;try{phase=String(window.MAIRDJ.diagnostics?.()?.phase||'');music=!!truth()?.get?.()?.isPlaying}catch{/* geen status: dan als pauze behandelen */phase='SPEAKING'}if(phase!=='SPEAKING'&&!music){try{window.MAIRRuntime?.record?.('dj.play-during-handoff',{phase},'info')}catch{/* alleen log */}try{window.JFMDJAudio?.unlock?.()?.catch?.(()=>{})}catch{/* ontgrendelen mislukt: de break valt dan zelf terug op muziek */}info('De DJ begint nu; daarna gaat de muziek verder.');return true}if(window.MAIRDJ.userOverride?.('PLAY_PAUSE')){info('DJ-break wordt afgerond; MAIR blijft daarna gepauzeerd.');return true}}return withBusy(async()=>{try{if(reloadIntent&&reloadNeedsGesture){const{state}=await restoreReloadPlayback();if(state)ingest(state,'primary-reload-gesture');truth()?.setExpectedLive?.(true,'reload-gesture');info('MAIRFM speelt.');return true}const playing=await observedPlaying();if(playing===null)return startDirect();return playing?pauseDirect():resumeDirect()}catch(e){return rememberError(e,'Play/pauze mislukt: ')}})}
  async function pause(){return withBusy(async()=>{try{return await pauseDirect()}catch(e){return rememberError(e,'Pauzeren mislukt: ')}})}
  async function resume(){return withBusy(async()=>{try{return await resumeDirect()}catch(e){return rememberError(e,'Hervatten mislukt: ')}})}

  // DJ-only transport uses the local Web Playback SDK first. This keeps the critical
  // handoff short and ordered; device-qualified Web API calls remain the fallback.
  async function djPauseDirect(expectedUri=''){
    const id=await freshDevice(),p=await ensurePlayer();
    const t=truth()?.get?.();if(expectedUri&&t?.uri&&t.uri!==expectedUri)throw Error('DJ-pauze hoort niet meer bij de huidige track.');
    let local=false;try{await p.pause();local=!!(await verifySdk(s=>s.paused&&(!expectedUri||sdkUri(s)===expectedUri),8))}catch(e){note('sdk-dj-pause-fallback',e,{expectedUri})}
    let s=await verify(x=>x.device?.id===id&&!x.is_playing&&(!expectedUri||x.item?.uri===expectedUri),3);
    if(!local&&!s){await api('/me/player/pause?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&!x.is_playing&&(!expectedUri||x.item?.uri===expectedUri),6)}
    if(!local&&!s)throw Error('Spotify bevestigde DJ-pauze niet.');if(s)ingest(s,'primary-dj-pause');truth()?.setExpectedLive?.(true,'dj-handoff');return true
  }
  async function djResumeDirect(expectedUri=''){
    const id=await freshDevice(),p=await ensurePlayer();
    const t=truth()?.get?.();if(expectedUri&&t?.uri&&t.uri!==expectedUri)throw Error('DJ-resume hoort niet meer bij de huidige track.');
    let local=false;try{await p.resume();local=!!(await verifySdk(s=>!s.paused&&(!expectedUri||sdkUri(s)===expectedUri),8))}catch(e){note('sdk-dj-resume-fallback',e,{expectedUri})}
    let s=await verify(x=>x.device?.id===id&&x.is_playing&&(!expectedUri||x.item?.uri===expectedUri),3);
    if(!local&&!s){await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&x.is_playing&&(!expectedUri||x.item?.uri===expectedUri),6)}
    if(!local&&!s)throw Error('Spotify bevestigde DJ-resume niet.');if(s)ingest(s,'primary-dj-resume');truth()?.setExpectedLive?.(true,'radio-live');recoveryFailures=0;recoveryCooldownUntil=0;return true
  }
  async function djRewindDirect(expectedUri=''){
    const id=await freshDevice(),p=await ensurePlayer();
    let local=false;try{await p.seek(0);local=!!(await verifySdk(s=>(!expectedUri||sdkUri(s)===expectedUri)&&Number(s.position||0)<1400,8))}catch(e){window.MAIRRuntime?.caught?.('playback-primary.djRewindDirect',e)}
    if(!local){await api('/me/player/seek?position_ms=0&device_id='+encodeURIComponent(id),{method:'PUT'});const s=await verify(x=>(!expectedUri||x.item?.uri===expectedUri)&&Number(x.progress_ms||0)<1800,5);if(!s)throw Error('Spotify bevestigde DJ-rewind niet.')}return true
  }
  async function djPause(uri=''){return withBusy(async()=>{try{return await djPauseDirect(uri)}catch(e){lastError=String(e?.message||e);return false}})}
  async function djResume(uri=''){return withBusy(async()=>{try{return await djResumeDirect(uri)}catch(e){lastError=String(e?.message||e);return false}})}
  async function djRewind(uri=''){return withBusy(async()=>{try{return await djRewindDirect(uri)}catch(e){lastError=String(e?.message||e);return false}})}

  async function advance({record=false,source='primary-next'}={}){
    const{id,state}=await ensureActive();const before=state?.item?.id||'';if(!before)throw Error('Er speelt nog geen nummer.');if(record)try{recordSkip(before)}catch{/* skip-statistiek is optioneel */};
    const fallbackUri=stationNeighbor(state,1);
    try{await api('/me/player/next?device_id='+encodeURIComponent(id),{method:'POST'})}catch(e){window.MAIRRuntime?.caught?.('playback-primary.advance2',e)}
    let s=await verify(x=>x.device?.id===id&&x.item?.id&&x.item.id!==before,6);
    if(!s){try{await player()?.nextTrack?.()}catch(e){note('sdk-next-failed',e)};s=await verify(x=>x.device?.id===id&&x.item?.id&&x.item.id!==before,4)}
    if(!s&&fallbackUri)s=await playContextDirect(fallbackUri,id,source+'-fallback');
    if(!s)throw Error('Spotify bevestigde volgende niet.');
    if(!s.is_playing){await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&x.is_playing,5)||s}
    ingest(s,source);truth()?.setExpectedLive?.(true,'radio-live');recoveryFailures=0;recoveryCooldownUntil=0;return s
  }
  async function fastNaturalAdvance(endedId){
    let s=await remote();
    // Spotify's Web API loopt vlak na een wissel achter en meldt dan nog de track die
    // net afgelopen is. Zonder deze controle concludeert MAIR "Spotify is niet
    // doorgegaan" en zet hij er een eigen track overheen - precies één seconde na de
    // natuurlijke wissel. Gemeten op 23-09-2026: Spotify ging zelf naar B, MAIR zette er
    // C overheen, en daardoor bleef de zender in een handvol nummers rondcirkelen terwijl
    // er eenenveertig in de wachtrij stonden. Geef de bron eerst even de tijd.
    if(!s?.item?.id||s.item.id===endedId)s=await verify(x=>x.item?.id&&x.item.id!==endedId,4)||s;
    if(s?.item?.id&&s.item.id!==endedId){
      if(!s.is_playing){const id=await freshDevice();await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.item?.id!==endedId&&x.is_playing,4)||s}
      ingest(s,'primary-natural-auto');return s
    }
    const fallbackUri=stationNeighbor(s,1);
    if(fallbackUri){
      const id=await freshDevice(),uris=stationContext(fallbackUri);
      await disableSpotifyShuffle(id);
      await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT',body:{uris,position_ms:0}});
      s=await verify(x=>x.device?.id===id&&x.is_playing&&uris.includes(x.item?.uri),6);
      if(s){ingest(s,'primary-natural-fast');truth()?.setExpectedLive?.(true,'radio-live');return s}
    }
    return advance({record:false,source:'primary-natural-end'})
  }
  // Door de DJ, niet door de luisteraar (Car Mode ritstart): telt niet als skip en leert dus niets over het afgebroken nummer.
  async function djNext(source='dj-next',uri=''){return withBusy(async()=>{try{markTransitionAction('RECOVERY',{source});if(uri){const{id}=await ensureActive();await playContextDirect(uri,id,source)}else await advance({record:false,source});return true}catch(e){return rememberError(e,'Volgende na DJ mislukt: ')}})}
  async function skip(delta){
    activateNow();
    /* Volgende terwijl het nummer vanzelf afloopt: de natuurlijke overgang en Volgende gingen allebei door en sloegen
       het volgende nummer over. Wacht de overgang af (max 5 s); is die gelukt, dan is 'niet dit nummer' al gebeurd. */
    if(delta>0&&endGuardBusy){const t0=Date.now();while(endGuardBusy&&Date.now()-t0<5000)await wait(60);if(Date.now()-lastNaturalAdvanceAt<6000){info('MAIRFM speelt het volgende nummer.');return true}}
    return withBusy(async()=>{
      try{
        const cause=delta>0?'USER_NEXT':'USER_PREVIOUS';if(window.MAIRDJ?.busy&&typeof window.MAIRDJ?.cancelActive==='function')await window.MAIRDJ.cancelActive(cause);
        if(delta>0){markTransitionAction('NEXT');await advance({record:true,source:'primary-next'});info('MAIRFM speelt.');return true}
        const{p,id,state}=await ensureActive();const before=state?.item?.id||'';if(!before)throw Error('Er speelt nog geen nummer.');markTransitionAction('PREVIOUS',{fromTrackId:before});const fallbackUri=stationNeighbor(state,-1);let position=Number(state?.progress_ms||0);if(!position)try{position=Number((await p.getCurrentState())?.position||0)}catch(e){window.MAIRRuntime?.caught?.('playback-primary.skip',e)}
        await api('/me/player/previous?device_id='+encodeURIComponent(id),{method:'POST'});
        /* Spotify herstart bij 'previous' de lopende track zodra die langer dan een paar
           seconden speelt; daarvoor stond hier een tweede aanroep. Die vuurde alleen ook
           als de eerste al gewisseld had, en dan sprong hij twee nummers terug. Nu wordt
           eerst gekeken of er al iets veranderd is. */
        if(position>3000){await wait(220);const moved=await verify(x=>x.item?.id&&x.item.id!==before,2);if(!moved){try{await p.previousTrack()}catch{await api('/me/player/previous?device_id='+encodeURIComponent(id),{method:'POST'})}}}let s=await verify(x=>x.device?.id===id&&x.item?.id&&x.item.id!==before,8);
        if(!s){try{await player()?.previousTrack?.()}catch(e){note('sdk-previous-failed',e)};s=await verify(x=>x.device?.id===id&&x.item?.id&&x.item.id!==before,5)}
        if(!s&&fallbackUri)s=await playContextDirect(fallbackUri,id,'primary-prev-fallback');if(!s)throw Error('Spotify bevestigde vorige niet.');if(!s.is_playing){await api('/me/player/play?device_id='+encodeURIComponent(id),{method:'PUT'});s=await verify(x=>x.device?.id===id&&x.is_playing,6)||s}ingest(s,'primary-prev');truth()?.setExpectedLive?.(true,'previous');recoveryFailures=0;recoveryCooldownUntil=0;info('MAIRFM speelt.');return true
      }catch(e){return rememberError(e,(delta>0?'Volgende':'Vorige')+' mislukt: ')}
    })
  }

  let lastNaturalAdvanceAt=0;
  async function handleNaturalEnd(detail={}){
    const endedId=String(detail.trackId||'');if(!endedId||endGuardBusy||lastNaturalEnd===endedId||busy||djOwnsTransport())return false;
    endGuardBusy=true;lastNaturalEnd=endedId;
    try{
      await wait(120);if(djOwnsTransport())return false;const s=await fastNaturalAdvance(endedId);if(!s)throw Error('Volgende track kon niet snel worden gestart.');lastNaturalAdvanceAt=Date.now();recoveries++;recoveryFailures=0;recoveryCooldownUntil=0;info('MAIRFM gaat automatisch door.');
      try{window.dispatchEvent(new CustomEvent('jfm:natural-next-ready',{detail:{endedTrackId:endedId,newTrackId:s?.item?.id||'',auto:true,fast:true}}))}catch{/* event-listener gooide: onschuldig */};return true
    }catch(e){return rememberError(e,'Automatisch doorgaan mislukt: ')}finally{endGuardBusy=false;setTimeout(()=>{if(lastNaturalEnd===endedId)lastNaturalEnd=''},1800)}
  }

  function endedPlayback(state,currentTruth=truth()?.get?.()){
    if(!state?.item)return null;
    const parked=Number(state.progress_ms||0)>0&&Number(state.item.duration_ms||0)>0&&Number(state.progress_ms)>=Number(state.item.duration_ms);
    if(state.is_playing&&!parked)return null;
    const remoteId=String(state.item.id||''),truthId=String(currentTruth?.trackId||''),sameTruth=!truthId||truthId===remoteId;
    const duration=Math.max(0,Number(state.item.duration_ms||0),sameTruth?Number(currentTruth?.durationMs||0):0);
    const position=Math.max(0,Number(state.progress_ms||0),sameTruth?Number(currentTruth?.progressMs||0):0);
    // is_playing van Spotify sluit een afgelopen track niet uit: een vastgelopen
    // speler blijft is_playing true melden met de positie geparkeerd op de duur.
    // Die vorm werd hierboven al weggefilterd; vandaar dat hij hier apart terugkomt.
    if(!remoteId||duration<=0||position<Math.max(0,duration-3500))return null;
    return{trackId:remoteId,uri:String(state.item.uri||currentTruth?.uri||''),durationMs:duration,positionMs:position,source:'primary-ended-recovery'}
  }

  async function watchdog(){
    if(reloadNeedsGesture||busy||endGuardBusy||djOwnsTransport())return false;
    const t=truth()?.get?.();if(!t?.expectedLive)return false;
    try{
      const sdk=await player()?.getCurrentState?.(),track=sdk?.track_window?.current_track,duration=Number(track?.duration_ms||0),position=Number(sdk?.position||0);
      // Twee vormen van een afgelopen track, en de tweede werd gemist. Gepauzeerd
      // vlak voor de duur is de bekende vorm. De andere is een vastgelopen speler:
      // de SDK houdt paused op false en laat zijn klok gewoon doorlopen voorbij de
      // duur, terwijl er geen geluid meer is. Gemeten op 23-09-2026: positie 325665
      // op een track van 173976 ms, paused false, en Spotify's Web API meldde
      // ondertussen is_playing true. Geen enkele bewaking zag dat, dus MAIR stond
      // ruim twee minuten stil zonder het te merken. Een positie voorbij de duur kan
      // bij gezond afspelen niet voorkomen - dan is de volgende track er al - dus
      // dit is een veilig en ondubbelzinnig signaal.
      const ended=duration>0&&(sdk?.paused?position>=Math.max(0,duration-3500):position>=duration);
      if(track?.id&&ended)return handleNaturalEnd({trackId:String(track.id),uri:String(track.uri||''),durationMs:duration,positionMs:Math.min(position,duration),source:sdk?.paused?'primary-sdk-watchdog':'primary-sdk-watchdog-stalled'});
    }catch(e){window.MAIRRuntime?.caught?.('playback-primary.watchdog',e)}
    return recover('watchdog')
  }

  async function playUri(uri){activateNow();if(!uri)return resume();return withBusy(async()=>{let actionId='';try{actionId=markTransitionAction('STATION_CHANGE',{expectedTrackId:String(uri).split(':').pop(),source:'playback-primary-play-uri'});const{id}=await ensureActive();await playContextDirect(uri,id,'primary-uri');recoveryFailures=0;recoveryCooldownUntil=0;return true}catch(e){window.MAIRTransitionController?.cancel?.(actionId,'play-uri-failed');return rememberError(e,'Track starten mislukt: ')}})}
  /* Eén herstel tegelijk: watchdog en foreground-return liepen samen, telden elk een hervatpoging en sloegen zo een nummer over dat al weer speelde. */
  let recoverP=null;
  function recover(reason='watchdog'){if(recoverP)return recoverP;recoverP=recoverOnce(reason).finally(()=>{recoverP=null});return recoverP}
  async function recoverOnce(reason='watchdog'){if((backgrounded()&&reason!=='device-rebuilt')||reloadNeedsGesture)return false;if(Date.now()<recoveryCooldownUntil||busy||endGuardBusy||djOwnsTransport())return false;const t=truth()?.get?.();if(!t?.expectedLive)return false;const reloadPending=!!reloadIntent,forceSync=/^(foreground-return|pageshow|visible|online|device-rebuilt)$/.test(String(reason));if(!reloadPending&&!forceSync&&truth()?.shouldRecover&&!truth().shouldRecover())return !!t.isPlaying;try{const{state:s}=reloadPending?await restoreReloadPlayback():await ensureActive({preserve:true});if(djOwnsTransport())return false;const ended=endedPlayback(s,t);if(ended)return handleNaturalEnd({...ended,source:`${ended.source}:${reason}`});if(s?.is_playing){ingest(s,reloadPending?'primary-reload-restored':'primary-recovery-already');recoveryFailures=0;recoveryCooldownUntil=0;return true}if(djOwnsTransport())return false;const stuckId=String(s?.item?.id||t.trackId||''),attempts=noteResumeAttempt(stuckId);const ok=await resume();if(ok){resumeGuardTrackId='';resumeGuardAttempts=0;recoveryFailures=0;recoveryCooldownUntil=0;recoveries++;info('Spotify-verbinding hersteld.');return true}/* Hervatten hielp niet. Na RESUME_GUARD_LIMIT pogingen op dezelfde track mag de radio exact een keer gecontroleerd doorgaan, nooit twee keer voor hetzelfde nummer. */if(stuckId&&attempts>=RESUME_GUARD_LIMIT&&resumeGuardAdvancedId!==stuckId&&!djOwnsTransport()){resumeGuardAdvancedId=stuckId;resumeGuardTrackId='';resumeGuardAttempts=0;info('Hetzelfde nummer bleef hangen. MAIR gaat een keer verder.');const advanced=await advance({record:false,source:'primary-resume-guard:'+reason});if(advanced){resumeGuardAdvances++;recoveries++;recoveryFailures=0;recoveryCooldownUntil=0;return true}}return ok}catch(e){if(e?.code==='RELOAD_GESTURE')return false;recoveryFailures++;if(recoveryFailures>=3){recoveryCooldownUntil=Date.now()+30000;recoveryFailures=0;info('Spotify-herstel wacht 30 seconden na meerdere fouten.',true)}return rememberError(e,'Playback-herstel mislukt: ')}}

  function actionFor(id){return id==='start'?start:id==='play'?playPause:id==='next'?()=>skip(1):id==='prev'?()=>skip(-1):null}
  function controlsOwned(){return['start','play','next','prev'].every(id=>$(id)?.dataset?.jfmOwner==='primary')}
  function bind(){if(bound&&controlsOwned())return true;if(!player()||!deviceId())return false;if(controlsOwned()){bound=true;setBusy(false);return true}bound=true;const own=(id,fn)=>{const old=$(id);if(!old)return;const b=old.cloneNode(true);old.replaceWith(b);b.disabled=false;b.dataset.jfmOwner='primary';b.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();activateNow();Promise.resolve(fn()).catch(()=>{})},true)};own('start',start);own('play',playPause);own('next',()=>skip(1));own('prev',()=>skip(-1));info('MAIRFM-player klaar.');return true}
  /* Play deed niks en het foutlog bleef leeg: leg elke druk op Play/Start vast, ook als de knop uit staat of iets erover ligt (dan komt er geen click). */document.addEventListener('pointerdown',e=>{for(const id of['play','start']){const b=$(id);if(!b||!b.getBoundingClientRect)continue;const r=b.getBoundingClientRect();if(!r.width||e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)continue;const t=e.target,raak=!!t?.closest?.('#'+id);/* Alleen loggen als de druk niet aankomt (knop uit of iets erover). Een gewone druk gaf elke keer een valse 'error'; geen speler/device logt de click-handler al als tik-. */if(!b.disabled&&raak)break;window.MAIRPlayerSnapshot?.('druk-'+id,{knopUit:!!b.disabled,raak,bedekt:raak?'':String(t?.id||t?.className||t?.tagName||'').slice(0,60),bound,busy,primaryDevice:deviceId()?'ja':'nee',owner:b.dataset?.jfmOwner||''});break}},true);document.addEventListener('click',e=>{const b=e.target?.closest?.('#start,#play,#next,#prev,#djNow');if(!b)return;activateNow();if((b.id==='start'||b.id==='play')&&(!bound||!deviceId()))window.MAIRPlayerSnapshot?.('tik-'+b.id+(b.disabled?'-uit':''));if(transportIds.has(b.id)&&!bound){e.preventDefault();e.stopImmediatePropagation();const fn=actionFor(b.id);if(bind()&&fn)Promise.resolve(fn()).catch(()=>{});else if(fn&&(b.id==='start'||b.id==='play')&&window.JFMSpotifySDK?.reconnect){/* Geen speler na een mislukte opstart: de tik zelf bouwt hem opnieuw op en start dan, in plaats van niks. */info('Spotify-speler wordt opnieuw opgebouwd…');window.JFMSpotifySDK.reconnect().then(()=>{if(!bind())throw Error('Spotify-speler is nog niet klaar.');return fn()}).catch(err=>{note('tap-reconnect-failed',err);rememberError(err,'Spotify-speler starten lukte niet: ')})}else info('MAIRFM-player wordt nog voorbereid. Tik over een moment opnieuw.',true)}},true);
  /* stability-core.js bouwt een weggevallen SDK-device zelf opnieuw op, ook in de achtergrond (iPhone-app). Een nieuw device speelt niets tot iemand play zegt: dat doet dit, alleen als MAIR live hoort te zijn. */window.addEventListener('mair:spotify-device-recovered',e=>{if(e.detail?.reason!=='sdk-not-ready')return;setTimeout(async()=>{const r=await remote();/* speelt Spotify al op een ander apparaat (speaker, Spotify-app), dan niet afpakken */if(r?.is_playing&&r.device?.id&&r.device.id!==e.detail.deviceId)return;recover('device-rebuilt').catch(()=>{})},300)});
  window.addEventListener('jfm:natural-track-end',e=>handleNaturalEnd(e.detail||{}).catch(()=>{}));

  let tries=0;const boot=()=>{if(bind())return;if(++tries<100)setTimeout(boot,120)};boot();
  window.addEventListener('pageshow',()=>setTimeout(()=>{bound=controlsOwned();tries=0;boot();recover('pageshow')},450));window.addEventListener('online',()=>setTimeout(()=>recover('online'),450));window.addEventListener('mair:wake',e=>{const d=e?.detail;if(d?.phase!=='reconcile'||d.reconciled)return;d.tasks?.push(recover('visible'))});/* Fase 1 van het wake-protocol in mair-background-guard.js. Dit was een eigen visibilitychange met een zelfgekozen vertraging van 450 ms, terwijl director.js op 0 ms al tekende met wat er nog in het geheugen stond. Reconciled betekent dat de eigenaar zelf al met Spotify heeft gepraat. */setInterval(()=>watchdog(),5000);/* 5s: de watchdog leest alleen lokale SDK-state zolang muziek speelt; Spotify wordt uitsluitend benaderd als playback daadwerkelijk stilstaat. */

  window.JFMPlayback={primary:true,version:'primary-v17-end-detection-guard',start,next:()=>skip(1),previous:()=>skip(-1),playPause,pause,resume,djPause,djResume,djRewind,djNext,djDuck,djUnduck,djMute,djUnmute:djUnduck,fadeOut,fadeTo,readVolume,restoreVolume,playUri,recover,setVolume,bindVolume,get ducked(){return ducked},get volume(){return volume},get appliedVolume(){return appliedVolume},handleNaturalEnd,ensureDevice:freshDevice,stationContext,get state(){return truth()?.get?.()||null},get health(){return{installed:!!window.__jfmPlaybackPrimaryInstalled,failures,recoveries,deviceHandovers,reloadRestores,reloadNeedsGesture,lastError,busy,endGuardBusy,djBusy:djOwnsTransport(),backgrounded:backgrounded(),deviceId:deviceId(),bound,startPending,recoveryFailures,recoveryCooldownMs:Math.max(0,recoveryCooldownUntil-Date.now()),resumeGuard:{trackId:resumeGuardTrackId,attempts:resumeGuardAttempts,advancedTrackId:resumeGuardAdvancedId,advances:resumeGuardAdvances}}}};
  window.JFMPlaybackPrimary='playback-primary';window.jfmPlayUri=playUri;window.jfmWebResume=resume;window.jfmWebPause=pause;window.jfmWebNext=()=>skip(1);window.jfmWebPrevious=()=>skip(-1);
  window.MAIRRuntime?.register?.('playback-primary',{version:'primary-v17-end-detection-guard',owner:'transport'});
})();
