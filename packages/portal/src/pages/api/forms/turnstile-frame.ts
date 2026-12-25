// GET /api/forms/turnstile-frame?cdata=<ticket nonce>&origin=<page origin>
//
// The installation's Cloudflare Turnstile widget, shown in a frame on
// published forms (render version 35). The widget's only hostname is this
// service's, so one widget protects every site and domain without setup.
// The frame posts the widget's events to the page that embeds it — and only
// to the origin it names, which must also be the frame's ancestor
// (frame-ancestors) — as { type: "typeroll:turnstile", event, … }:
//   token (with `token`), expired, error (with Cloudflare's `code`),
//   interactive (Cloudflare asks the visitor to confirm: show the frame),
//   settled (hide it again).
// The page may send { type: "typeroll:turnstile", command: "reset" } for a
// fresh answer; when Cloudflare's script never loaded, the frame answers with
// the same error again, so the page does not wait for nothing. The ticket nonce goes with the answer as its cData; the
// submit endpoint checks it and the hostname (lib/forms/turnstile.ts).

import type { APIRoute } from 'astro';
import { randomBytes } from 'node:crypto';
import { platformTurnstile } from '../../../lib/forms/turnstile';

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

function pageOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin === value ? url.origin : null;
  } catch { return null; }
}

/** JSON safe inside an inline script. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

export function turnstileFrameHtml(input: { siteKey: string; cdata: string; origin: string; scriptNonce: string }): string {
  const config = scriptJson({ sitekey: input.siteKey, cdata: input.cdata, origin: input.origin });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spam check</title>
<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style>
</head>
<body>
<div id="w"></div>
<script nonce="${input.scriptNonce}">
(function(){
"use strict";
var c=${config};
function send(m){m.type="typeroll:turnstile";try{parent.postMessage(m,c.origin)}catch(e){}}
var id=null,failed="";
window.trTurnstileReady=function(){
  try{
    id=turnstile.render("#w",{sitekey:c.sitekey,cData:c.cdata,action:"form",appearance:"interaction-only","response-field":false,
      callback:function(t){send({event:"token",token:t})},
      "expired-callback":function(){send({event:"expired"})},
      "error-callback":function(code){send({event:"error",code:String(code||"")});return true},
      "before-interactive-callback":function(){send({event:"interactive"})},
      "after-interactive-callback":function(){send({event:"settled"})}});
  }catch(e){failed="render";send({event:"error",code:"render"})}
};
window.addEventListener("message",function(ev){
  if(ev.source!==parent||ev.origin!==c.origin)return;
  var d=ev.data;if(!d||d.type!=="typeroll:turnstile"||d.command!=="reset")return;
  if(id!==null&&window.turnstile)try{turnstile.reset(id)}catch(e){}
  else if(failed)send({event:"error",code:failed});
});
var s=document.createElement("script");
s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=trTurnstileReady";
s.async=true;s.onerror=function(){failed="script";send({event:"error",code:"script"})};
document.head.appendChild(s);
})();
</script>
</body>
</html>`;
}

export const GET: APIRoute = ({ request }) => {
  const widget = platformTurnstile();
  if (!widget) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const url = new URL(request.url);
  const cdata = url.searchParams.get('cdata') ?? '';
  const origin = pageOrigin(url.searchParams.get('origin'));
  if (!NONCE.test(cdata) || !origin) return new Response('Bad request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const scriptNonce = randomBytes(16).toString('base64');
  return new Response(turnstileFrameHtml({ siteKey: widget.siteKey, cdata, origin, scriptNonce }), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': [
        "default-src 'none'",
        `script-src 'nonce-${scriptNonce}' https://challenges.cloudflare.com`,
        'frame-src https://challenges.cloudflare.com',
        'connect-src https://challenges.cloudflare.com',
        "style-src 'unsafe-inline'",
        "base-uri 'none'",
        "form-action 'none'",
        // Only the page the frame reports to may show it.
        `frame-ancestors ${origin}`,
      ].join('; '),
    },
  });
};
