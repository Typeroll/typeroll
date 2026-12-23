// Forms 2.0 client runtime, shipped as an inline <script> with any page
// that renders a core/form block (same one-per-bundle model as
// BLOCKS_RUNTIME_CSS). Plain ES2019, no dependencies, ~3 KB.
//
// Progressive enhancement: without JS the <form> is a normal POST to the
// submit endpoint (HTML confirmation page — the 0.11.0 flow). With JS:
//   - intercepts submit, talks the v1 JSON protocol (`_protocol=1`)
//   - renders per-field errors into the blocks' error slots
//   - swaps prerendered static steps locally; injects server-rendered
//     html for dynamic steps; Back, per-step button labels, progress and
//     step announcements (see "Step navigation" below)
//   - promotes data-required → el.required (the template engine can't
//     conditionally emit bare attributes)
//   - disables the controls of hidden steps, so native validation and the
//     posted FormData cover the visible step only
//   - slider value readout; proof-of-work computation (see below)
//   - fills hidden utm_* fields from the page URL (see "Campaign parameters")
//   - preview mode (data-tr-preview): simulates the submit endpoint in the
//     browser and sends nothing (see "Preview mode" below)
//   - posts campaign values (URL, then the Attribution cookies) as _tr_utm_*
//     and fires the submission's ad-platform conversion through the
//     Integrations app's providers, after consent (see "Conversions" below)
//
// Anti-abuse (forms.typeroll.com is very public):
//   - Proof-of-work: the form carries data-pow-bits + the token; the
//     runtime brute-forces a nonce so sha256(token + "." + bucket + "." +
//     nonce) has N leading zero bits, computed in the background on first
//     interaction so the user never waits. Submissions without _pow are
//     still accepted server-side but under a much stricter rate limit —
//     no-JS visitors keep working, bulk bots pay either CPU or throttle.
//   - The runtime only ever posts to the form's baked action URL.
//
// Which forms it runs: the renderer lists the submit URLs of the forms it
// rendered itself in window.__trFormActions, set by the same script that
// carries the runtime (formsRuntimeScript below, appended after the page body
// is sanitized). A form whose action is not on that list is left alone and
// stays a plain HTML form, so the JSON replies the runtime acts on (step
// markup, redirects, the Turnstile frame) come only from endpoints the
// renderer chose. A page without the list enhances no form.

export const FORMS_RUNTIME_VERSION = 4;

export const FORMS_RUNTIME_JS = String.raw`(function(){
"use strict";
function $(s,r){return (r||document).querySelector(s)}
function $all(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))}
function sha256(buf){return crypto.subtle.digest("SHA-256",buf)}
function leadZeroBits(bytes){var n=0;for(var i=0;i<bytes.length;i++){var b=bytes[i];if(b===0){n+=8;continue}while((b&128)===0){n++;b<<=1}break}return n}
async function computePow(seed,bits){var enc=new TextEncoder();for(var nonce=0;;nonce++){var d=await sha256(enc.encode(seed+"."+nonce));if(leadZeroBits(new Uint8Array(d))>=bits)return String(nonce);if(nonce%2000===1999)await new Promise(function(r){setTimeout(r,0)})}}
function fieldError(form,name,msg){var slot=$('[data-error-for="'+(window.CSS&&CSS.escape?CSS.escape(name):name)+'"]',form);var wrap=slot&&slot.closest(".form-field");if(slot){slot.textContent=msg;slot.hidden=!msg}if(wrap){if(msg)wrap.setAttribute("data-invalid","");else wrap.removeAttribute("data-invalid")}}
function clearErrors(form){$all(".form-field-error",form).forEach(function(e){e.hidden=true;e.textContent=""});$all("[data-invalid]",form).forEach(function(e){e.removeAttribute("data-invalid")});var top=$(".form-toplevel-error",form);if(top){top.hidden=true;top.textContent=""}}
function topError(form,msg){var el=$(".form-toplevel-error",form);if(el){el.textContent=msg;el.hidden=false;el.focus&&el.focus()}}
// Visitor-facing texts come from the rendered form (data-msg-*, in the
// site's language; see formMessage); the English fallbacks only cover
// markup that predates an attribute.
function msg(form,key,fallback){return form.getAttribute("data-msg-"+key)||fallback}
// Cloudflare Turnstile (data-tr-turnstile holds the site key): one shared
// script per page, loaded only when a form asks for it. Its answer goes with
// the first step as cf-turnstile-response; the server decides whether one is
// required, so a blocked script never stops a form that does not need it.
function turnstileApi(){if(window.turnstile)return Promise.resolve(window.turnstile);if(!window.__trTurnstile){window.__trTurnstile=new Promise(function(resolve,reject){var s=document.createElement("script");s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";s.async=true;s.onload=function(){window.turnstile?resolve(window.turnstile):reject(new Error("turnstile"))};s.onerror=function(){window.__trTurnstile=null;reject(new Error("turnstile"))};document.head.appendChild(s)})}return window.__trTurnstile}
function turnstileFor(form){var box=$("[data-tr-turnstile]",form);if(!box)return null;var ts={id:null,token:"",waiters:[],started:false};
  var settle=function(t){ts.token=t;var w=ts.waiters;ts.waiters=[];w.forEach(function(f){f(t)})};
  ts.start=function(){if(ts.started)return;ts.started=true;turnstileApi().then(function(api){ts.id=api.render(box,{sitekey:box.getAttribute("data-tr-turnstile"),appearance:"interaction-only","response-field":false,callback:function(t){settle(t)},"expired-callback":function(){ts.token=""},"error-callback":function(){settle("")}})}).catch(function(){ts.started=false;settle("")})};
  ts.get=function(){ts.start();if(ts.token)return Promise.resolve(ts.token);return new Promise(function(resolve){ts.waiters.push(resolve);setTimeout(function(){resolve(ts.token)},30000)})};
  // An answer is single-use: after a post, ask for a fresh one.
  ts.reset=function(){ts.token="";if(ts.id!==null&&window.turnstile)try{window.turnstile.reset(ts.id)}catch(e){}};
  ts.done=function(){box.hidden=true};
  if("IntersectionObserver" in window){var io=new IntersectionObserver(function(es){if(es.some(function(e){return e.isIntersecting})){io.disconnect();ts.start()}});io.observe(form)}
  return ts}
// Native constraint validation must only see the visible step. Hidden steps
// stay in the one <form>, so their required controls would block every
// submit ("An invalid form control is not focusable"). Disabled controls are
// barred from validation in every engine and are not posted; the server only
// accepts the current step's declared fields, so nothing it expects is lost.
// data-tr-step-off marks the controls the runtime disabled, so controls an
// author disabled stay disabled when their step is shown.
function setStepActive(el,on){$all("input,select,textarea,button",el).forEach(function(c){if(on){if(c.hasAttribute("data-tr-step-off")){c.removeAttribute("data-tr-step-off");c.disabled=false}}else if(!c.disabled){c.disabled=true;c.setAttribute("data-tr-step-off","")}})}
function syncSteps(form){$all("[data-form-step], [data-form-dynamic-step]",form).forEach(function(el){setStepActive(el,!el.hidden)})}
// ── Step navigation ─────────────────────────────────────────────────────
// form.__trSteps is the visitor's way through the form: one entry per step
// shown, the current one last. Back pops it and shows the previous step
// with its values (they stay in the DOM, only disabled while hidden); it
// sends nothing. A dynamic step's markup is kept on its entry when another
// dynamic step replaces it. After every change the submit button takes the
// step's label (data-submit-label), Back shows from the second step, the
// progress indicator moves and a polite live region announces the step.
function dynOf(form){return $("[data-form-dynamic-step]",form)}
function focusStep(el){var h=el&&$("h1, h2, h3, h4, h5, h6, legend, label",el);if(h){if(!h.hasAttribute("tabindex"))h.setAttribute("tabindex","-1");h.focus({preventScroll:false})}}
function showStep(form,id){var found=false;$all("[data-form-step]",form).forEach(function(el){var on=el.getAttribute("data-form-step")===id;el.hidden=!on;if(on)found=true});var dyn=dynOf(form);if(found&&dyn)dyn.hidden=true;syncSteps(form);if(found)focusStep($('[data-form-step="'+id+'"]',form));return found}
function currentStep(form){var dyn=dynOf(form);if(dyn&&!dyn.hidden)return dyn;return $all("[data-form-step]",form).filter(function(el){return !el.hidden})[0]||null}
function stepTrail(form){if(!form.__trSteps){var el=currentStep(form);form.__trSteps=[{id:el?el.getAttribute("data-form-step")||"":"",dyn:false}]}return form.__trSteps}
function announcer(form){var el=form.__trLive;if(!el){el=document.createElement("div");el.className="form-step-status";el.setAttribute("aria-live","polite");el.style.cssText="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap";form.appendChild(el);form.__trLive=el}return el}
function stepChanged(form,announce){
  var trail=stepTrail(form),el=currentStep(form),btn=$('[type="submit"]',form);
  if(btn){if(form.__trLabel==null)form.__trLabel=btn.textContent;var label=(el&&el.getAttribute("data-submit-label"))||form.__trLabel;if(btn.textContent!==label)btn.textContent=label}
  var back=$("[data-form-back]",form);if(back)back.hidden=trail.length<2;
  var text="",progress=$("[data-form-progress]",form);
  if(progress){var total=parseInt(progress.getAttribute("data-progress-total")||"1",10)||1,n=Math.min(trail.length,total);text=(progress.getAttribute("data-progress-template")||"{n} / {total}").replace("{n}",n).replace("{total}",total);var t=$(".form-progress-text",progress),fill=$(".form-progress-fill",progress);if(t)t.textContent=text;if(fill)fill.style.width=Math.round(10000*n/total)/100+"%"}
  if(announce){var h=el&&$("h1, h2, h3, h4, h5, h6, legend",el),l=el&&$("label",el);announcer(form).textContent=[text,h?h.textContent.trim():l?l.textContent.trim():""].filter(Boolean).join(": ")}
}
function goToStep(form,id){if(!showStep(form,id))return false;stepTrail(form).push({id:id,dyn:false});stepChanged(form,true);return true}
function dynLabel(form,out){return out.submit_label||(out.final?form.getAttribute("data-label-final"):form.getAttribute("data-label-continue"))||""}
function enterDynamic(form,dyn,entry){$all("[data-form-step]",form).forEach(function(el){el.hidden=true});dyn.hidden=false;dyn.setAttribute("data-step-id",entry.id);if(entry.label)dyn.setAttribute("data-submit-label",entry.label);else dyn.removeAttribute("data-submit-label")}
function goToDynamic(form,html,out){var dyn=dynOf(form);if(!dyn)return;var trail=stepTrail(form),top=trail[trail.length-1];if(top&&top.dyn)top.nodes=Array.prototype.slice.call(dyn.childNodes);dyn.innerHTML=html;var entry={id:out.step||"",dyn:true,label:dynLabel(form,out)};enterDynamic(form,dyn,entry);trail.push(entry);init(form);stepChanged(form,true);focusStep(dyn)}
function goBack(form){var trail=stepTrail(form);if(trail.length<2)return;trail.pop();var to=trail[trail.length-1],dyn=dynOf(form);clearErrors(form);
  if(to.dyn&&dyn){if(to.nodes){dyn.replaceChildren.apply(dyn,to.nodes);to.nodes=null}enterDynamic(form,dyn,to);syncSteps(form);focusStep(dyn)}else showStep(form,to.id);
  stepChanged(form,true)}
// ── Remote-backed forms (prefill + session) ─────────────────────────────
// Two generic capabilities, declared per form, that the runtime implements
// without knowing which app asked for them:
//
//   data-tr-hydrate            GET the action and prefill fields from the
//                              response's fields: [{name, value}].
//   data-tr-session-param="t"  Exchange ?t= for a session token on first
//                              load, keep it for the tab, and send it as a
//                              bearer afterwards.
//
// A directory listing-edit form uses both. So would a booking amendment, an
// RSVP change, or a customer-portal detail form — none of which the forms
// module needs to hear about.
function wrapOf(form){return form.closest("[data-tr-form]")}
function sessKey(form){return "tr-form-"+(form.action||"")}
function sessGet(form){try{return sessionStorage.getItem(sessKey(form))||""}catch(e){return ""}}
function sessSet(form,v){try{v?sessionStorage.setItem(sessKey(form),v):sessionStorage.removeItem(sessKey(form))}catch(e){}}
function authHeaders(form){var t=sessGet(form);return t?{Authorization:"Bearer "+t}:{}}
function fillFields(form,fields){form.__remoteFields=fields||[];(fields||[]).forEach(function(f){
  var el=form.elements[f.name];
  if(!el&&f.type==="hidden"){el=document.createElement("input");el.type="hidden";el.name=f.name;form.appendChild(el)}
  if(!el)return;
  if(f.type==="hidden"&&el.tagName==="INPUT")el.type="hidden";
  var controls=el.length!==undefined&&!el.tagName?Array.from(el):[el];
  controls.forEach(function(input){
    if(input.type==="radio")input.checked=f.value!=null&&input.value===String(f.value);
    else if(input.type==="checkbox")input.checked=Array.isArray(f.value)?f.value.indexOf(input.value)!==-1:f.value===true;
    else if(input.tagName==="SELECT"&&input.multiple)Array.from(input.options).forEach(function(o){o.selected=Array.isArray(f.value)&&f.value.indexOf(o.value)!==-1});
    else input.value=f.value==null?"":typeof f.value==="object"?JSON.stringify(f.value):String(f.value);
    if(f.allowed_domains&&input.type==="email"){
      var workEmail=msg(form,"work-email","Use a work email on {domains}.").replace("{domains}",f.allowed_domains.join(msg(form,"or"," or "))),helpText=workEmail+" "+msg(form,"work-email-limit","Two links per profile in 24 hours.");
      var help=document.createElement("p");help.className="form-field-help";help.textContent=helpText;
      help.id="domain-"+f.name;input.insertAdjacentElement("afterend",help);input.setAttribute("aria-describedby",help.id);
      input.addEventListener("input",function(){var host="";try{host=new URL("https://"+input.value.trim().split("@").pop()).hostname.toLowerCase().replace(/\.$/,"").replace(/^www\./,"")}catch(e){}
        var invalid=input.value&&f.allowed_domains.indexOf(host)===-1;input.setCustomValidity(invalid?workEmail:"");input.setAttribute("aria-invalid",String(!!invalid));help.textContent=invalid?input.validationMessage:helpText;});
    }
  });
});form.__remoteBaseline={};(fields||[]).forEach(function(f){form.__remoteBaseline[f.name]=JSON.stringify(readRemoteField(form,f))})}
function readRemoteField(form,f){var el=form.elements[f.name];if(!el)return undefined;
  var controls=el.length!==undefined&&!el.tagName?Array.from(el):[el];
  if(f.type==="boolean"){var radio=controls.find(function(i){return i.type==="radio"&&i.checked});return radio?radio.value==="true":controls[0].type==="checkbox"?controls[0].checked:null}
  if(f.type==="multiselect"||f.type==="page_ref_list")return controls[0].tagName==="SELECT"?Array.from(controls[0].selectedOptions).map(function(o){return o.value}):controls.filter(function(i){return i.checked}).map(function(i){return i.value});
  var value=controls[0].value;if(f.type==="number")return value===""?null:Number(value);
  if(["object","array","list"].indexOf(f.type)!==-1){if(!value.trim())return null;try{return JSON.parse(value)}catch(e){throw Error("Invalid structured answer")}}
  return value;
}
function hydrated(form,data){fillFields(form,data.fields);form.__hydrated=true;form.__baseRevision=data.revision||"";form.__requestId=crypto.randomUUID();
  if(data.title){var title=document.createElement("p");title.textContent=data.title;form.prepend(title)}
  form.addEventListener("input",function(){form.__requestId=crypto.randomUUID()});
}
function expiredMsg(form){return msg(form,"expired","This link is no longer valid. Please request a new one.")}
function retryMsg(form,seconds){var hours=Math.ceil(seconds/3600);return hours<=1?msg(form,"retry-hour","Try again in 1 hour."):msg(form,"retry-hours","Try again in {n} hours.").replace("{n}",hours)}
async function remoteInit(form,param){
  var url=new URL(location.href);
  var one=param?url.searchParams.get(param):null;
  try{
    if(one){
      var exchange=new URL(form.action,location.href);
      var wrapper=form.closest("[data-tr-session-exchange]");
      var explicit=wrapper&&wrapper.getAttribute("data-tr-session-exchange")==="confirm_post";
      url.searchParams.delete(param);
      history.replaceState(null,"",url.pathname+(url.search||"")+url.hash);
      if(explicit){
        var start=document.createElement("button");start.type="button";start.textContent=document.documentElement.lang.indexOf("sv")===0?"Börja redigera":"Start editing";
        start.style.cssText="font:inherit;min-height:44px;padding:.65rem 1rem";
        form.prepend(start);
        await new Promise(function(resolve){start.addEventListener("click",function(){start.disabled=true;resolve()},{once:true})});
        start.remove();
      }else exchange.searchParams.set(param,one);
      var res=await fetch(exchange.href,explicit?{method:"POST",headers:{Accept:"application/json","Content-Type":"application/json"},body:JSON.stringify({action:"redeem",token:one})}:{headers:{Accept:"application/json"}});
      var data=await res.json().catch(function(){return null});
      if(!res.ok||!data||data.ok===false){topError(form,expiredMsg(form));return}
      sessSet(form,data.session_token||"");
      // Drop the one-time token from the URL so it isn't left in history,
      // bookmarks, or the Referer of anything this page loads afterwards.
      url.searchParams.delete(param);
      history.replaceState(null,"",url.pathname+(url.search||"")+url.hash);
      hydrated(form,data);
      return;
    }
    if(param&&!sessGet(form)){topError(form,expiredMsg(form));return}
    var r2=await fetch(form.action,{headers:Object.assign({Accept:"application/json"},authHeaders(form))});
    if(r2.ok){var d2=await r2.json().catch(function(){return null});if(d2)hydrated(form,d2);return}
    if(param){sessSet(form,"");topError(form,expiredMsg(form))}
  }catch(e){topError(form,msg(form,"fail","Something went wrong."))}
}
// ── Preview mode ────────────────────────────────────────────────────────
// Portal previews render the form with data-tr-preview: the step graph and
// the submit endpoint's field rules and messages (formPreviewSteps). The
// runtime then plays the endpoint's part in the browser: it validates the
// visible step like the server, advances steps and clearly reports
// that nothing was sent instead of showing a successful submission. It never sends a request. Only the portal's preview renderer
// emits the attribute; the published site's markup never carries it.
var EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function previewSteps(form){try{var steps=JSON.parse(form.getAttribute("data-tr-preview")||"[]");return Array.isArray(steps)?steps:[]}catch(e){return []}}
function previewValue(fd,f){var all=fd.getAll(f.name).map(String);if(f.list)return all.filter(function(v){return v!==""});if(!all.length)return undefined;var v=all[all.length-1];if(f.type==="boolean")return v==="true"?true:v==="false"?false:v===""||v==="null"?null:v;return v}
function previewErrors(step,fd){var errs=[];((step&&step.fields)||[]).forEach(function(f){
  var raw=previewValue(fd,f),str=raw==null?"":String(raw).trim(),code=null;
  if(f.required&&str==="")code="required";
  else if(str!==""){
    if(f.type==="boolean"&&raw!==true&&raw!==false&&raw!=="null")code="invalid_boolean";
    else if(f.type==="email"&&!EMAIL_RE.test(str))code="invalid_email";
    else{
      if(f.pattern){try{if(!new RegExp("^(?:"+f.pattern+")$").test(str))code="pattern"}catch(e){}}
      if(!code&&f.type==="number"){var n=Number(str);if(f.min!=null&&n<f.min)code="min";else if(f.max!=null&&n>f.max)code="max"}
      else if(!code){if(f.min!=null&&str.length<f.min)code="min";else if(f.max!=null&&str.length>f.max)code="max"}
    }
  }
  if(code)errs.push({field:f.name,code:code,message:(f.messages&&f.messages[code])||code});
});return errs}
// A form's own completion text (data-msg-done, the form's success message)
// may hold basic formatting. It is rebuilt from the elements below, links only
// with an http(s), mailto or tel address; any other element leaves its text.
var RICH={A:1,B:1,BR:1,EM:1,I:1,LI:1,OL:1,P:1,SMALL:1,SPAN:1,STRONG:1,U:1,UL:1},RICH_SKIP={SCRIPT:1,STYLE:1,TEMPLATE:1,IFRAME:1,OBJECT:1,EMBED:1,NOSCRIPT:1,TEXTAREA:1,TITLE:1,SELECT:1,SVG:1,MATH:1};
function richInto(target,source){Array.prototype.forEach.call(source.childNodes,function(n){
  if(n.nodeType===3){target.appendChild(document.createTextNode(n.nodeValue));return}
  if(n.nodeType!==1)return;var tag=String(n.tagName).toUpperCase();if(RICH_SKIP[tag]===1)return;
  var el=target;
  if(RICH[tag]===1){el=document.createElement(tag);
    if(tag==="A"){var href=n.getAttribute("href");try{if(href&&/^(https?|mailto|tel):$/.test(new URL(href,document.baseURI).protocol)){el.setAttribute("href",href);if(n.getAttribute("target")==="_blank"){el.setAttribute("target","_blank");el.setAttribute("rel","noopener noreferrer")}}}catch(e){}}
    target.appendChild(el)}
  richInto(el,n)})}
function richText(target,html){var doc=null;try{doc=new DOMParser().parseFromString(String(html),"text/html")}catch(e){}if(doc&&doc.body)richInto(target,doc.body);else target.textContent=String(html)}
function revealDone(region){var done=$(".form-done",region)||region;if(!done.hasAttribute("tabindex"))done.setAttribute("tabindex","-1");if(done.focus)done.focus({preventScroll:true});if(done.scrollIntoView)done.scrollIntoView({block:"center",behavior:"auto"})}
function previewDone(form){
  var region=wrapOf(form)||form;
  var done=document.createElement("div");done.className="form-done form-preview-result";done.setAttribute("role","alert");
  done.textContent=msg(form,"preview-refused","This is a preview – nothing was sent.");
  region.replaceChildren(done);revealDone(region);
}
function previewSubmit(form){
  var visible=$all("[data-form-step]",form).filter(function(el){return !el.hidden})[0];
  var id=visible?visible.getAttribute("data-form-step"):"";
  var step=previewSteps(form).find(function(s){return s.id===id});
  var errs=previewErrors(step,new FormData(form));
  if(errs.length){errs.forEach(function(e){fieldError(form,e.field,e.message)});var first=$("[data-invalid] .form-input, [data-invalid] input",form);if(first)first.focus();return}
  if(step&&step.next&&goToStep(form,step.next))return;
  previewDone(form);
}
// ── Campaign parameters ─────────────────────────────────────────────────
// A hidden field named utm_* (utm_source, utm_medium, utm_campaign, …)
// takes the same-named query parameter of this page's URL; the field's own
// value is the fallback for visits without it. Only the current URL is
// read and nothing is stored in the browser, so no consent is involved.
// Keeping a campaign across pages (first or last touch) is not Core's.
function fillCampaign(form){var q;try{q=new URLSearchParams(location.search)}catch(e){return}
  $all('input[type="hidden"]',form).forEach(function(el){if(!/^utm_[A-Za-z0-9_]{1,64}$/.test(el.name))return;var v=(q.get(el.name)||"").trim();if(v)el.value=v.slice(0,255)})}
async function loadOptions(form){
  if(!form.hasAttribute("data-live-options")||form.hasAttribute("data-tr-preview"))return;
  if(form.__optionsLoading)return;
  form.__optionsLoading=true;form.__optionsReady=false;
  try{
    var url=new URL(form.action,location.href);url.pathname="/api/forms/options";url.search="";
    var res=await fetch(url.href,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:(form.elements._token||{}).value||""})});
    var response=await res.json();if(!res.ok)throw Error();
    Object.keys(response.options||{}).forEach(function(name){
      var source=response.options[name],field=$('[data-field="'+CSS.escape(name)+'"]',form);if(!field)return;
      var selected=(form.elements[name]||{}).value||"",select=$("select",field),radio=$("input[type=radio]",field);
      if(select){select.replaceChildren();source.options.forEach(function(o){var option=document.createElement("option");option.value=o.value;option.textContent=o.label;select.append(option)});select.value=source.options.some(function(o){return o.value===selected})?selected:(source.options[0]||{}).value||"";}
      else if(field.getAttribute("data-block")==="form_radio_group"){
        var required=source.required===true||(radio&&radio.required);
        $all('label',field).forEach(function(n){n.remove()});
        source.options.forEach(function(o){var label=document.createElement("label"),input=document.createElement("input"),text=document.createElement("span");label.className="form-choice";input.type="radio";input.name=name;input.value=o.value;input.required=required;input.checked=o.value===selected;text.textContent=o.label;label.append(input,text);field.append(label)});
      }
      if(source.notice){var hidden=form.elements[source.notice.field];if(hidden)hidden.value=source.notice.version;var notice=$('[data-live-notice="'+CSS.escape(name)+'"]',form);if(!notice){notice=document.createElement("p");notice.setAttribute("data-live-notice",name);field.after(notice)}notice.textContent=source.notice.text;}
    });
    form.__optionsReady=true;
  }catch(e){topError(form,"Live choices could not be loaded. Reload this page to try again.");}
  finally{form.__optionsLoading=false;}
}
// ── Conversions ─────────────────────────────────────────────────────────
// <html data-tr-conversions='{"meta":true,"ga4":true,"gtm":true}'> turns
// them on (form-conversions.ts decides per site and render version). After
// a successful submission the reply's conversion (event names, an event id
// from the submission id, identifier and campaign parameters, never
// answers) goes to window.typerollConversions.report, which waits for
// cookie consent and fires it once.
//
// Campaign values: utm_* from this page's URL, else the Attribution app's
// last-touch, then first-touch cookie (tr_attr_last_v1, tr_attr_first_v1).
// They go with every post to Core's submit endpoint as _tr_utm_*; the server
// keeps them on the submission and hands them to app actions. Meta's
// _fbp/_fbc (or an fbc built from ?fbclid=) are added only with consent,
// for the Conversions API.
var CONV=null,UTM=["utm_source","utm_medium","utm_campaign","utm_content","utm_term"];
function convCfg(){if(CONV===null){CONV=false;try{var a=document.documentElement.getAttribute("data-tr-conversions");if(a)CONV=JSON.parse(a)||false}catch(e){CONV=false}}return CONV}
function consentState(){try{var c=window.typerollConsent;if(!c||typeof c.get!=="function")return "none";return c.get()||"unset"}catch(e){return "unset"}}
function granted(){var s=consentState();return s==="none"||s==="all"}
function cookieVal(name){try{var m=document.cookie.match(new RegExp("(?:^|;\\s*)"+name+"=([^;]+)"));return m?decodeURIComponent(m[1]):""}catch(e){return ""}}
function attrCookie(name){var raw=cookieVal(name);if(!raw)return null;try{var x=JSON.parse(raw);return x&&x.v===1&&x.expires_at>Date.now()&&x.values&&typeof x.values==="object"?x.values:null}catch(e){return null}}
function campaign(){var q,out={},fromUrl=false;try{q=new URLSearchParams(location.search)}catch(e){q=new URLSearchParams()}
  UTM.forEach(function(k){var v=(q.get(k)||"").trim();if(v){out[k]=v.slice(0,255);fromUrl=true}});
  if(!fromUrl){var s=attrCookie("tr_attr_last_v1")||attrCookie("tr_attr_first_v1")||{};UTM.forEach(function(k){var v=typeof s[k]==="string"?s[k].trim():"";if(v)out[k]=v.slice(0,255)})}
  return out}
function adIds(){var o={};if(!granted())return o;var fbp=cookieVal("_fbp"),fbc=cookieVal("_fbc"),fbclid="";try{fbclid=(new URLSearchParams(location.search).get("fbclid")||"").trim()}catch(e){}
  if(/^fb\.\d\.\d+\.\d+$/.test(fbp))o._tr_fbp=fbp;
  if(/^fb\.\d\.\d+\.[A-Za-z0-9_-]{1,500}$/.test(fbc))o._tr_fbc=fbc;else if(/^[A-Za-z0-9_-]{1,500}$/.test(fbclid))o._tr_fbc="fb.1."+Date.now()+"."+fbclid;
  return o}
function coreSubmit(form){try{return /\/api\/forms\/submit\/?$/.test(new URL(form.action,location.href).pathname)}catch(e){return false}}
// Only posts to Core's own submit endpoint carry these fields: a form that
// posts to an app endpoint keeps exactly the fields its app declared.
function convFields(form,fd){if(!coreSubmit(form))return;var c=campaign();Object.keys(c).forEach(function(k){fd.set("_tr_"+k,c[k])});var cfg=convCfg();if(!cfg)return;fd.set("_tr_consent",consentState());fd.set("_tr_page",location.origin+location.pathname);if(cfg.meta){var ids=adIds();Object.keys(ids).forEach(function(k){fd.set(k,ids[k])})}if(form.__trNotice)fd.set("_tr_notice","1")}
function convNotice(form){var cfg=convCfg();if(!cfg||!cfg.notice||form.__trNotice||!$('input[type="email"]',form))return;var p=document.createElement("p");p.className="form-conversion-notice";p.textContent=cfg.notice;var row=$(".form-actions",form)||$('[type="submit"]',form);if(row&&row.parentNode)row.parentNode.insertBefore(p,row);else form.appendChild(p);form.__trNotice=true}
// Firing, the consent wait and the once-per-event-id rule live in the page's
// conversion API (form-conversions.ts CONVERSIONS_RUNTIME_JS), shared with
// app components and page scripts. It validates the reply's descriptor too,
// which matters for forms that post to an app endpoint.
function conversion(c){var api=window.typerollConversions;if(!api||!c)return false;try{var r=api.report(c);return r.status==="sent"&&r.sent.length>0}catch(e){return false}}
function init(form){
  $all("[data-required]",form).forEach(function(el){el.required=el.getAttribute("data-required")==="true"});
  // A required checkbox group needs one checked box: every box is required
  // until one is checked, so the browser's own message and focus apply.
  $all('[data-block="form_checkbox_group"]',form).forEach(function(g){var boxes=$all("input[data-required-group]",g);if(!boxes.length||g.__trRequired)return;g.__trRequired=true;var sync=function(){var any=boxes.some(function(b){return b.checked});boxes.forEach(function(b){b.required=!any})};g.addEventListener("change",sync);sync()});
  $all('[data-block="form_slider"]',form).forEach(function(w){var inp=$("input[type=range]",w),out=$(".form-slider-value",w),unit=w.getAttribute("data-unit")||"";if(!inp||!out||w.__trReady)return;w.__trReady=true;var upd=function(){out.textContent=inp.value+(unit?" "+unit:"")};inp.addEventListener("input",upd);upd()});
  $all('[data-clear-answer]',form).forEach(function(button){if(button.__trReady)return;button.__trReady=true;button.addEventListener("click",function(){var name=button.getAttribute("data-clear-answer");$all('input[type=radio]',button.parentElement).forEach(function(input){input.checked=false});form.__cleared=form.__cleared||{};form.__cleared[name]=true;form.dispatchEvent(new Event("input",{bubbles:true}))})});
  fillCampaign(form);
  convNotice(form);
  loadOptions(form);
  syncSteps(form);
  // init runs again after a dynamic step is injected so its new fields get
  // the enhancements above; listeners on the form itself bind only once, or
  // every later submit would post twice.
  if(form.__trBound)return;form.__trBound=true;
  announcer(form);stepChanged(form,false);
  var back=$("[data-form-back]",form);if(back)back.addEventListener("click",function(){goBack(form)});
  var wrap=wrapOf(form);
  if(wrap){try{var context=JSON.parse(wrap.getAttribute("data-tr-context-params")||"[]"),action=new URL(form.action),source=new URL(location.href);context.forEach(function(key){if(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)&&["issuer","org_id","site_id","installation_id","session","token","grant"].indexOf(key)===-1&&key!==wrap.getAttribute("data-tr-session-param")&&source.searchParams.has(key))action.searchParams.set(key,source.searchParams.get(key))});form.action=action.href}catch(e){}}
  var preview=form.hasAttribute("data-tr-preview");
  var sessParam=wrap?wrap.getAttribute("data-tr-session-param"):null;
  var remote=!preview&&(!!sessParam||!!(wrap&&wrap.hasAttribute("data-tr-hydrate")));
  if(remote&&!form.__remoteReady){form.__remoteReady=true;remoteInit(form,sessParam)}
  var bits=preview?0:parseInt(form.getAttribute("data-pow-bits")||"0",10);
  var token=(form.elements._token||{}).value||"";
  var powP=null,powStart=function(){if(!powP&&bits>0&&window.crypto&&crypto.subtle){var bucket=Math.floor(Date.now()/6e5);powP=computePow(token+"."+bucket,bits).then(function(n){return bucket+"."+n})}};
  form.addEventListener("focusin",powStart,{once:true});
  var ts=turnstileFor(form);if(ts)form.addEventListener("focusin",ts.start,{once:true});
  form.addEventListener("submit",async function(ev){
    ev.preventDefault();clearErrors(form);if(preview){previewSubmit(form);return}if(remote&&!form.__hydrated){topError(form,msg(form,"loading","Wait for the form to load before submitting. If loading failed, reload this page."));return}if(form.hasAttribute("data-live-options")&&!form.__optionsReady){topError(form,"Wait for the live choices to load, or reload this page.");return}powStart();
    var btn=$('[type="submit"]',form);if(btn)btn.disabled=true;
    var firstStep=!(form.elements._state&&form.elements._state.value);
    try{
      var fd=new FormData(form);fd.set("_protocol","1");if(form.__retry)fd.set("_retry",form.__retry);
      // With Back, a visitor may send an earlier step again: name the step,
      // so the server updates the same partial submission.
      if(back){var trail=stepTrail(form);fd.set("_step",trail[trail.length-1].id)}
      var renderVersion=form.getAttribute("data-render-version")||document.documentElement.getAttribute("data-tr-render");if(renderVersion)fd.set("_rv",renderVersion);
      if(remote)$all('[data-block="form_checkbox_group"]',form).forEach(function(group){var input=$('input[type="checkbox"]',group);if(input&&!input.disabled&&!fd.has(input.name))fd.set(input.name,"")});
      $all('[data-block="form_boolean"]',form).forEach(function(group){var first=$("input[type=radio]",group);if(first&&!fd.has(first.name)&&form.__cleared&&form.__cleared[first.name])fd.set(first.name,"null")});
      if(remote&&form.__remoteFields){
        fd.set("_request_id",form.__requestId||crypto.randomUUID());
        fd.set("request_id",form.__requestId||crypto.randomUUID());
        if(form.__baseRevision)fd.set("_base_revision",form.__baseRevision);
        form.__remoteFields.forEach(function(f){
          var value=readRemoteField(form,f);
          if(form.__baseRevision&&JSON.stringify(value)===form.__remoteBaseline[f.name]){fd.delete(f.name);return}
          if(value===undefined)return;
          fd.delete(f.name);
          if(Array.isArray(value)&&["multiselect","page_ref_list"].indexOf(f.type)!==-1){if(!value.length)fd.set(f.name,"");else value.forEach(function(v){fd.append(f.name,v)})}
          else fd.set(f.name,value===null?"null":typeof value==="object"?JSON.stringify(value):String(value));
        });
      }
      convFields(form,fd);
      if(powP){try{fd.set("_pow",await powP)}catch(e){}}
      if(ts&&firstStep){var answer=await ts.get();if(answer)fd.set("cf-turnstile-response",answer)}
      var hdrs=Object.assign({Accept:"application/json"},sessParam?authHeaders(form):{});
      var res=await fetch(form.action,{method:"POST",body:fd,headers:hdrs});
      var out=await res.json().catch(function(){return null});
      if(!out){topError(form,msg(form,"fail","Something went wrong."));return}
      if(!res.ok||out.ok===false){
        if(out.retry)form.__retry=out.retry;
        if(out.message||out.error)topError(form,(out.message||out.error)+(out.retry_after?" "+retryMsg(form,out.retry_after):""));
        (out.errors||[]).forEach(function(e){if(e.field)fieldError(form,e.field,e.message);else topError(form,e.message)});
        var first=$("[data-invalid] .form-input, [data-invalid] input",form);if(first)first.focus();
        return;
      }
      if(out.state&&form.elements._state){form.elements._state.value=out.state;if(ts)ts.done()}
      powP=null;if(bits>0)powStart();
      if(out.done){
        if(out.form_id){var detail={form_id:out.form_id,results:out.results||[]};if(out.conversion&&out.conversion.event_id)detail.event_id=out.conversion.event_id;form.dispatchEvent(new CustomEvent("typeroll:form-success",{bubbles:true,detail:detail}))}
        var fired=out.conversion?conversion(out.conversion):false;
        var redirect=form.getAttribute("data-redirect")||"";
        // A form action's redirect (a Recurring Events thank-you page) applies
        // from render version 20, only as a path on this site and only when
        // the form names none of its own.
        if(!redirect&&typeof out.redirect==="string"&&parseInt(document.documentElement.getAttribute("data-tr-render")||form.getAttribute("data-render-version")||"0",10)>=20&&/^\/(?![\/\\])[^\s]*$/.test(out.redirect))redirect=out.redirect;
        // Give a provider call made just now a moment to leave before navigating.
        if(/^(https?:\/\/|\/(?![\/\\]))/i.test(redirect)){if(fired)await new Promise(function(r){setTimeout(r,600)});location.assign(redirect);return}
        var region=form.closest("[data-tr-form]")||form;
        if(out.message){region.replaceChildren();var message=document.createElement("div");message.className="form-done";message.setAttribute("role","status");message.textContent=out.message;region.append(message)}else if(out.html){region.innerHTML=out.html}else{var doneText=msg(form,"done","Thanks!"),doneEl=document.createElement("div");doneEl.className="form-done";doneEl.setAttribute("role","status");richText(doneEl,doneText);region.replaceChildren(doneEl)}
        revealDone(region);
        return;
      }
      if(out.html)goToDynamic(form,out.html,out);
      else if(out.next_step)goToStep(form,out.next_step);
    }catch(e){topError(form,msg(form,"fail","Something went wrong."))}
    finally{if(btn)btn.disabled=false;if(ts&&firstStep)ts.reset()}
  });
}
// The forms of this page: see "Which forms it runs" in forms-runtime.ts.
var ACTIONS=[];
function actionKey(url){var u=new URL(url,document.baseURI);return u.origin+u.pathname}
(function(){var list=window.__trFormActions;if(!Array.isArray(list))return;list.forEach(function(a){if(typeof a!=="string")return;try{ACTIONS.push(actionKey(a))}catch(e){}})})();
function ownForm(form){try{var a=form.action;return typeof a==="string"&&ACTIONS.indexOf(actionKey(a))!==-1}catch(e){return false}}
function boot(){$all("form[data-tr-form-el]").filter(ownForm).forEach(init)}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot();
})();`;

// ─── Render version 35: bot protection ─────────────────────────────────────
//
// Pages from render version 35 run the same runtime with these additions,
// applied as exact replacements so every earlier version keeps
// FORMS_RUNTIME_JS byte for byte (each replacement must match once):
//   - A ticket per page view. On first focus the runtime asks the forms
//     service next to the submit URL (…/api/forms/ticket) for a signed,
//     single-use ticket and sends it with the first step as `_ticket`. The
//     server keeps a first step without one as spam. The runtime waits until
//     the ticket is `min_submit_ms` old before posting, and fetches a new one
//     and posts again once when the server says it expired or was used.
//   - Turnstile chosen by the server. The ticket names the check: the site's
//     own widget (`site_key`, rendered in the page as before) or the
//     installation's (`frame_url`: Cloudflare's widget in a frame served by
//     the forms service, whose answer arrives by postMessage from that
//     origin only). The ticket's nonce goes with the check as its cData.
//   - No proof-of-work: the page carries data-pow-bits="0".

function patch(source: string, replacements: ReadonlyArray<readonly [string, string]>): string {
  let out = source;
  for (const [from, to] of replacements) {
    const at = out.indexOf(from);
    if (at < 0 || out.indexOf(from, at + 1) >= 0) throw new Error(`forms runtime v35: anchor not unique: ${from.slice(0, 60)}`);
    out = out.slice(0, at) + to + out.slice(at + from.length);
  }
  return out;
}

const TICKET_JS = String.raw`
// Render version 35: a single-use ticket per page view (see forms-runtime.ts).
function ticketFor(form,onTicket){var input=form.elements._ticket;if(!input)return null;var tk={p:null,v:null};
  tk.start=function(){if(tk.p)return tk.p;var url;try{url=new URL("ticket",form.action).href}catch(e){return Promise.resolve(null)}var body=new FormData();body.set("_token",(form.elements._token||{}).value||"");
    tk.p=fetch(url,{method:"POST",body:body,headers:{Accept:"application/json"}}).then(function(r){return r.ok?r.json():null}).then(function(d){if(!d||typeof d.ticket!=="string"){tk.p=null;return null}var now=Date.now();tk.v={ticket:d.ticket,nonce:String(d.nonce||""),min_at:now+(Number(d.min_submit_ms)||0),expires_at:now+Math.max(0,(Number(d.expires_in_ms)||0)-60000)};try{onTicket(d,tk.v)}catch(e){}return tk.v}).catch(function(){tk.p=null;return null});return tk.p};
  tk.get=function(){if(tk.v&&Date.now()>tk.v.expires_at){tk.v=null;tk.p=null}return tk.start()};
  tk.reset=function(){tk.v=null;tk.p=null};
  return tk}
// The installation's Turnstile: Cloudflare's widget in a frame from the forms
// service. Messages count only from that frame and its origin.
function frameTurnstile(form,src){var box=$("[data-tr-turnstile-slot]",form);if(!box)return null;var origin;try{origin=new URL(src).origin}catch(e){return null}
  var ts={token:"",waiters:[],started:false,frame:null};
  var settle=function(t){ts.token=t;var w=ts.waiters;ts.waiters=[];w.forEach(function(f){f(t)})};
  window.addEventListener("message",function(ev){if(!ts.frame||ev.source!==ts.frame.contentWindow||ev.origin!==origin)return;var d=ev.data;if(!d||d.type!=="typeroll:turnstile")return;
    if(d.event==="token")settle(String(d.token||""));else if(d.event==="expired")ts.token="";else if(d.event==="error")settle("");
    else if(d.event==="interactive"){ts.frame.removeAttribute("data-collapsed");ts.frame.removeAttribute("tabindex")}else if(d.event==="settled"){ts.frame.setAttribute("data-collapsed","");ts.frame.setAttribute("tabindex","-1")}});
  ts.start=function(){if(ts.started)return;ts.started=true;var f=document.createElement("iframe");var u=new URL(src);u.searchParams.set("origin",location.origin);f.src=u.href;f.title=box.getAttribute("data-title")||"Spam check";f.setAttribute("data-collapsed","");f.setAttribute("tabindex","-1");f.setAttribute("referrerpolicy","no-referrer");box.appendChild(f);ts.frame=f;box.hidden=false};
  ts.get=function(){ts.start();if(ts.token)return Promise.resolve(ts.token);return new Promise(function(resolve){ts.waiters.push(resolve);setTimeout(function(){resolve(ts.token)},30000)})};
  ts.reset=function(){ts.token="";if(ts.frame&&ts.frame.contentWindow)try{ts.frame.contentWindow.postMessage({type:"typeroll:turnstile",command:"reset"},origin)}catch(e){}};
  ts.done=function(){box.hidden=true};
  return ts}
// The site's own Turnstile widget, rendered in the page as before.
function siteTurnstile(form,key,nonce){var box=$("[data-tr-turnstile-slot]",form);if(!box||!/^[0-9A-Za-z_-]{10,128}$/.test(key))return null;box.setAttribute("data-tr-turnstile",key);if(nonce)box.setAttribute("data-tr-turnstile-cdata",nonce);box.hidden=false;return turnstileFor(form)}
`;

/** The runtime for pages from render version 35. */
export const FORMS_RUNTIME_JS_V35 = patch(FORMS_RUNTIME_JS, [
  // The site's widget carries the ticket's nonce as its cData.
  ['"response-field":false,', '"response-field":false,cData:box.getAttribute("data-tr-turnstile-cdata")||undefined,'],
  // Ticket and frame helpers, next to the Turnstile helper.
  ['// Native constraint validation must only see the visible step.', `${TICKET_JS.trim()}\n// Native constraint validation must only see the visible step.`],
  // The ticket starts on first focus; it decides the Turnstile check.
  ['var ts=turnstileFor(form);if(ts)form.addEventListener("focusin",ts.start,{once:true});',
    'var ts=turnstileFor(form);if(ts)form.addEventListener("focusin",ts.start,{once:true});\n  var tk=ticketFor(form,function(d,v){if(ts||!d.turnstile)return;ts=d.turnstile.frame_url?frameTurnstile(form,String(d.turnstile.frame_url)):siteTurnstile(form,String(d.turnstile.site_key||""),v.nonce);if(ts)ts.start()});if(tk)form.addEventListener("focusin",function(){tk.start()},{once:true});'],
  // A retry after an expired or used ticket is the runtime's own, once.
  ['form.addEventListener("submit",async function(ev){\n    ev.preventDefault();',
    'form.addEventListener("submit",async function(ev){\n    ev.preventDefault();var autoRetry=form.__trAutoRetry;form.__trAutoRetry=false;'],
  // The first step sends the ticket, no sooner than the ticket allows.
  ['if(ts&&firstStep){var answer=await ts.get();',
    'if(tk&&firstStep){var tv=await tk.get();if(tv){fd.set("_ticket",tv.ticket);var wait=tv.min_at-Date.now();if(wait>0)await new Promise(function(r){setTimeout(r,Math.min(wait,10000))})}}\n      if(ts&&firstStep){var answer=await ts.get();'],
  ['      if(!res.ok||out.ok===false){',
    '      if(!res.ok||out.ok===false){\n        var code=(out.errors&&out.errors[0]&&out.errors[0].code)||out.code;\n        if(firstStep&&tk&&!autoRetry&&(code==="ticket_expired"||code==="ticket_used"||code==="too_fast")){tk.reset();form.__trAutoRetry=true;setTimeout(function(){form.dispatchEvent(new Event("submit",{cancelable:true}))},code==="too_fast"?1500:0);return}'],
  // A ticket is used once the first step is accepted.
  ['if(out.state&&form.elements._state){form.elements._state.value=out.state;if(ts)ts.done()}',
    'if(firstStep&&tk)tk.reset();\n      if(out.state&&form.elements._state){form.elements._state.value=out.state;if(ts)ts.done()}'],
]);

/**
 * The forms runtime a page renders with at a render version. Every version
 * before 35 gets FORMS_RUNTIME_JS byte for byte.
 */
export function formsRuntimeJs(renderVersion: number | undefined): string {
  return typeof renderVersion === 'number' && renderVersion >= 35 ? FORMS_RUNTIME_JS_V35 : FORMS_RUNTIME_JS;
}

/**
 * The submit URL of a form shell exactly as renderFormHtml returned it, or
 * null when the markup is not one. Only the shell's own <form> tag is read:
 * the form's stylesheet, which precedes it, is skipped as a whole, so no text
 * a form carries can stand in for the tag.
 */
export function renderedFormAction(shellHtml: string): string | null {
  const wrapper = /^<div data-tr-form="[^"<>]*"[^<>]*>\s*/.exec(shellHtml);
  if (!wrapper) return null;
  let rest = shellHtml.slice(wrapper[0].length);
  while (/^<style\b[^<>]*>/.test(rest)) {
    // renderFormHtml leaves no "</style" inside a stylesheet, so the first one ends it.
    const end = rest.toLowerCase().indexOf('</style>');
    if (end < 0) return null;
    rest = rest.slice(end + '</style>'.length).replace(/^\s+/, '');
  }
  const form = /^<form data-tr-form-el(?=[\s>])[^<>]*?\saction="([^"<>]*)"/.exec(rest);
  if (!form) return null;
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return form[1]!.replace(/&(amp|lt|gt|quot|#39);/g, (_m, name: string) => entities[name]!);
}

/**
 * The content of the page's forms <script>: the submit URLs of the forms the
 * renderer rendered on this page (window.__trFormActions), then the runtime
 * for the render version. The runtime enhances only forms that post to one of
 * these URLs (compared by origin and path), so pass the action of every form
 * shell the page got from renderFormHtml, and nothing taken from page content.
 * Emit it after the page body has been sanitized.
 */
export function formsRuntimeScript(renderVersion: number | undefined, formActions: Iterable<string>): string {
  const list = JSON.stringify([...new Set(formActions)]).replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `window.__trFormActions=${list};\n${formsRuntimeJs(renderVersion)}`;
}
