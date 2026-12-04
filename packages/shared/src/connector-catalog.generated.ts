// Generated from packages/shared/connectors by scripts/generate-connectors.mjs. Do not edit.
import type { Connector } from './connectors.js';

export const CONNECTOR_CATALOG: readonly Connector[] = [
  {
    "schema": 1,
    "id": "google_analytics",
    "name": "Google Analytics 4",
    "group": "analytics",
    "docs": "https://support.google.com/analytics/answer/9539598",
    "order": 10,
    "connection": [
      {
        "key": "measurement_id",
        "label": "Measurement ID",
        "placeholder": "G-XXXXXXXXXX",
        "pattern": "^G-[A-Z0-9]{4,20}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script async src=\"https://www.googletagmanager.com/gtag/js?id={{measurement_id}}\"></script><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','{{measurement_id}}');</script>"
    }
  },
  {
    "schema": 1,
    "id": "google_tag_manager",
    "name": "Google Tag Manager",
    "group": "analytics",
    "docs": "https://support.google.com/tagmanager/answer/6103696",
    "order": 20,
    "connection": [
      {
        "key": "container_id",
        "label": "Container ID",
        "placeholder": "GTM-XXXXXXX",
        "pattern": "^GTM-[A-Z0-9]{4,20}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','{{container_id}}');</script>"
    }
  },
  {
    "schema": 1,
    "id": "hotjar",
    "name": "Hotjar",
    "group": "analytics",
    "order": 30,
    "connection": [
      {
        "key": "site_id",
        "label": "Site ID",
        "placeholder": "1234567",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script>(function(h,o,t,j,a,r){h.hj=h.hj||function(){(h.hj.q=h.hj.q||[]).push(arguments)};h._hjSettings={hjid:{{site_id}},hjsv:6};a=o.getElementsByTagName('head')[0];r=o.createElement('script');r.async=1;r.src=t+h._hjSettings.hjid+j+h._hjSettings.hjsv;a.appendChild(r);})(window,document,'https://static.hotjar.com/c/hotjar-','.js?sv=');</script>"
    }
  },
  {
    "schema": 1,
    "id": "microsoft_clarity",
    "name": "Microsoft Clarity",
    "group": "analytics",
    "order": 40,
    "connection": [
      {
        "key": "project_id",
        "label": "Project ID",
        "placeholder": "abcdefghij",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script>(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src=\"https://www.clarity.ms/tag/\"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,\"clarity\",\"script\",\"{{project_id}}\");</script>"
    }
  },
  {
    "schema": 1,
    "id": "plausible",
    "name": "Plausible",
    "group": "analytics",
    "order": 50,
    "connection": [
      {
        "key": "domain",
        "label": "Domain",
        "placeholder": "example.com",
        "pattern": "^[a-z0-9.-]{3,253}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script defer data-domain=\"{{domain}}\" src=\"https://plausible.io/js/script.js\"></script>"
    }
  },
  {
    "schema": 1,
    "id": "fathom",
    "name": "Fathom Analytics",
    "group": "analytics",
    "order": 60,
    "connection": [
      {
        "key": "site_id",
        "label": "Site ID",
        "placeholder": "ABCDEFGH",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script src=\"https://cdn.usefathom.com/script.js\" data-site=\"{{site_id}}\" defer></script>"
    }
  },
  {
    "schema": 1,
    "id": "matomo",
    "name": "Matomo",
    "group": "analytics",
    "order": 70,
    "connection": [
      {
        "key": "url",
        "label": "Matomo URL",
        "placeholder": "https://analytics.example.com",
        "pattern": "^https:\\/\\/[a-z0-9.-]{3,253}(\\/[A-Za-z0-9/_-]*)?$"
      },
      {
        "key": "site_id",
        "label": "Site ID",
        "placeholder": "1",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "analytics",
      "placement": "head",
      "html": "<script>var _paq=window._paq=window._paq||[];_paq.push(['trackPageView']);_paq.push(['enableLinkTracking']);(function(){var u=\"{{url|no_trailing_slash}}/\";_paq.push(['setTrackerUrl',u+'matomo.php']);_paq.push(['setSiteId','{{site_id}}']);var d=document,g=d.createElement('script'),s=d.getElementsByTagName('script')[0];g.async=true;g.src=u+'matomo.js';s.parentNode.insertBefore(g,s);})();</script>"
    }
  },
  {
    "schema": 1,
    "id": "meta_pixel",
    "name": "Meta Pixel (Facebook)",
    "group": "advertising",
    "order": 80,
    "connection": [
      {
        "key": "pixel_id",
        "label": "Pixel ID",
        "placeholder": "123456789012345",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','{{pixel_id}}');fbq('track','PageView');</script>"
    }
  },
  {
    "schema": 1,
    "id": "linkedin_insight",
    "name": "LinkedIn Insight Tag",
    "group": "advertising",
    "order": 90,
    "connection": [
      {
        "key": "partner_id",
        "label": "Partner ID",
        "placeholder": "1234567",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "body_end",
      "html": "<script>_linkedin_partner_id=\"{{partner_id}}\";window._linkedin_data_partner_ids=window._linkedin_data_partner_ids||[];window._linkedin_data_partner_ids.push(_linkedin_partner_id);(function(l){if(!l){window.lintrk=function(a,b){window.lintrk.q.push([a,b])};window.lintrk.q=[]}var s=document.getElementsByTagName(\"script\")[0];var b=document.createElement(\"script\");b.type=\"text/javascript\";b.async=true;b.src=\"https://snap.licdn.com/li.lms-analytics/insight.min.js\";s.parentNode.insertBefore(b,s);})(window.lintrk);</script>"
    }
  },
  {
    "schema": 1,
    "id": "tiktok_pixel",
    "name": "TikTok Pixel",
    "group": "advertising",
    "order": 100,
    "connection": [
      {
        "key": "pixel_id",
        "label": "Pixel ID",
        "placeholder": "CXXXXXXXXXXXXXXXXXXX",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=[\"page\",\"track\",\"identify\",\"instances\",\"debug\",\"on\",\"off\",\"once\",\"ready\",\"alias\",\"group\",\"enableCookie\",\"disableCookie\"];ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.load=function(e){var n=\"https://analytics.tiktok.com/i18n/pixel/events.js\";ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=n;ttq._t=ttq._t||{};ttq._t[e]=+new Date;ttq._o=ttq._o||{};ttq._o[e]={};var o=d.createElement(\"script\");o.type=\"text/javascript\";o.async=!0;o.src=n+\"?sdkid=\"+e+\"&lib=\"+t;var a=d.getElementsByTagName(\"script\")[0];a.parentNode.insertBefore(o,a)};ttq.load('{{pixel_id}}');ttq.page();}(window,document,'ttq');</script>"
    }
  },
  {
    "schema": 1,
    "id": "pinterest_tag",
    "name": "Pinterest Tag",
    "group": "advertising",
    "order": 110,
    "connection": [
      {
        "key": "tag_id",
        "label": "Tag ID",
        "placeholder": "2612345678901",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>!function(e){if(!window.pintrk){window.pintrk=function(){window.pintrk.queue.push(Array.prototype.slice.call(arguments))};var n=window.pintrk;n.queue=[],n.version=\"3.0\";var t=document.createElement(\"script\");t.async=!0,t.src=e;var r=document.getElementsByTagName(\"script\")[0];r.parentNode.insertBefore(t,r)}}(\"https://s.pinimg.com/ct/core.js\");pintrk('load','{{tag_id}}');pintrk('page');</script>"
    }
  },
  {
    "schema": 1,
    "id": "snap_pixel",
    "name": "Snap Pixel",
    "group": "advertising",
    "order": 120,
    "connection": [
      {
        "key": "pixel_id",
        "label": "Pixel ID",
        "placeholder": "00000000-0000-0000-0000-000000000000",
        "pattern": "^[A-Za-z0-9-]{8,64}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>(function(e,t,n){if(e.snaptr)return;var a=e.snaptr=function(){a.handleRequest?a.handleRequest.apply(a,arguments):a.queue.push(arguments)};a.queue=[];var s='script';var r=t.createElement(s);r.async=!0;r.src=n;var u=t.getElementsByTagName(s)[0];u.parentNode.insertBefore(r,u)})(window,document,'https://sc-static.net/scevent.min.js');snaptr('init','{{pixel_id}}');snaptr('track','PAGE_VIEW');</script>"
    }
  },
  {
    "schema": 1,
    "id": "reddit_pixel",
    "name": "Reddit Pixel",
    "group": "advertising",
    "order": 130,
    "connection": [
      {
        "key": "advertiser_id",
        "label": "Advertiser ID",
        "placeholder": "t2_xxxxxxx",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>!function(w,d){if(!w.rdt){var p=w.rdt=function(){p.sendEvent?p.sendEvent.apply(p,arguments):p.callQueue.push(arguments)};p.callQueue=[];var t=d.createElement(\"script\");t.src=\"https://www.redditstatic.com/ads/pixel.js\";t.async=!0;var s=d.getElementsByTagName(\"script\")[0];s.parentNode.insertBefore(t,s)}}(window,document);rdt('init','{{advertiser_id}}');rdt('track','PageVisit');</script>"
    }
  },
  {
    "schema": 1,
    "id": "x_pixel",
    "name": "X (Twitter) Pixel",
    "group": "advertising",
    "order": 140,
    "connection": [
      {
        "key": "pixel_id",
        "label": "Pixel ID",
        "placeholder": "oXXXXX",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>!function(e,t,n,s,u,a){e.twq||(s=e.twq=function(){s.exe?s.exe.apply(s,arguments):s.queue.push(arguments)},s.version='1.1',s.queue=[],u=t.createElement(n),u.async=!0,u.src='https://static.ads-twitter.com/uwt.js',a=t.getElementsByTagName(n)[0],a.parentNode.insertBefore(u,a))}(window,document,'script');twq('config','{{pixel_id}}');</script>"
    }
  },
  {
    "schema": 1,
    "id": "bing_uet",
    "name": "Microsoft Advertising (UET)",
    "group": "advertising",
    "order": 150,
    "connection": [
      {
        "key": "tag_id",
        "label": "UET Tag ID",
        "placeholder": "12345678",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "head",
      "html": "<script>(function(w,d,t,r,u){var f,n,i;w[u]=w[u]||[],f=function(){var o={ti:\"{{tag_id}}\"};o.q=w[u],w[u]=new UET(o),w[u].push(\"pageLoad\")},n=d.createElement(t),n.src=r,n.async=1,n.onload=n.onreadystatechange=function(){var s=this.readyState;s&&s!==\"loaded\"&&s!==\"complete\"||(f(),n.onload=n.onreadystatechange=null)},i=d.getElementsByTagName(t)[0],i.parentNode.insertBefore(n,i)})(window,document,\"script\",\"//bat.bing.com/bat.js\",\"uetq\");</script>"
    }
  },
  {
    "schema": 1,
    "id": "hubspot",
    "name": "HubSpot",
    "group": "marketing",
    "order": 160,
    "connection": [
      {
        "key": "portal_id",
        "label": "Hub ID",
        "placeholder": "1234567",
        "pattern": "^[0-9]{1,32}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "body_end",
      "html": "<script id=\"hs-script-loader\" async defer src=\"https://js.hs-scripts.com/{{portal_id}}.js\"></script>"
    }
  },
  {
    "schema": 1,
    "id": "mailchimp",
    "name": "Mailchimp",
    "group": "marketing",
    "order": 170,
    "connection": [
      {
        "key": "user_id",
        "label": "Connected Site ID",
        "placeholder": "abc123def456",
        "pattern": "^[A-Za-z0-9_-]{1,64}$",
        "help": "Only for pop-up forms and site tracking. Optional."
      },
      {
        "key": "api_key",
        "label": "API key",
        "secret": true,
        "placeholder": "…-us21",
        "help": "For adding people from forms. Mailchimp → Profile → Extras → API keys. It ends with the data centre, for example -us21.",
        "pattern": "^[A-Za-z0-9]{10,64}-[a-z]{2,4}[0-9]{1,3}$"
      }
    ],
    "tag": {
      "consent": "marketing",
      "placement": "body_end",
      "html": "<script id=\"mcjs\">!function(c,h,i,m,p){m=c.createElement(h),p=c.getElementsByTagName(h)[0],m.async=1,m.src=i,p.parentNode.insertBefore(m,p)}(document,\"script\",\"https://chimpstatic.com/mcjs-connected/js/users/{{user_id}}.js\");</script>"
    },
    "description": "Show your Mailchimp pop-up forms and add people from your forms to an audience.",
    "docs": "https://mailchimp.com/help/about-api-keys/",
    "form_action": {
      "label": "Add to a Mailchimp audience",
      "description": "Add the person to a Mailchimp audience. Someone who has unsubscribed stays unsubscribed.",
      "hosts": [
        "*.api.mailchimp.com"
      ],
      "basic": {
        "username": "typeroll",
        "password": "{{api_key}}"
      },
      "fields": [
        {
          "key": "audience_id",
          "type": "text",
          "label": "Audience ID",
          "required": true,
          "pattern": "^[A-Za-z0-9]{6,20}$",
          "help": "Mailchimp → Audience → Settings → Audience name and defaults."
        },
        {
          "key": "email_field",
          "type": "form_field",
          "label": "Email field",
          "required": true,
          "default": "email",
          "format": "email",
          "help": "The form field that holds the email address."
        },
        {
          "key": "merge_fields",
          "type": "field_map",
          "label": "Other fields",
          "pattern": "^[A-Z][A-Z0-9_]{0,9}$",
          "upper": true,
          "max": 30,
          "help": "Optional. Mailchimp tag = form field, for example: FNAME=first_name, LNAME=last_name"
        },
        {
          "key": "tags",
          "type": "list",
          "label": "Tags",
          "max": 10,
          "help": "Optional, comma-separated."
        },
        {
          "key": "double_opt_in",
          "type": "boolean",
          "label": "Ask new people to confirm by email",
          "default": true
        }
      ],
      "requests": [
        {
          "method": "PUT",
          "url": "https://{{api_key|after:-}}.api.mailchimp.com/3.0/lists/{{audience_id}}/members/{{email_field|trim|lower|md5}}",
          "json": {
            "email_address": "{{email_field}}",
            "status_if_new": {
              "$if": "double_opt_in",
              "then": "pending",
              "else": "subscribed"
            },
            "merge_fields": "{{merge_fields}}"
          }
        },
        {
          "when": "tags",
          "method": "POST",
          "url": "https://{{api_key|after:-}}.api.mailchimp.com/3.0/lists/{{audience_id}}/members/{{email_field|trim|lower|md5}}/tags",
          "json": {
            "tags": {
              "$each": "tags",
              "as": {
                "name": "{{item}}",
                "status": "active"
              }
            }
          }
        }
      ],
      "error": "title"
    }
  },
  {
    "schema": 1,
    "id": "intercom",
    "name": "Intercom",
    "group": "support",
    "order": 190,
    "connection": [
      {
        "key": "app_id",
        "label": "App ID",
        "placeholder": "abcd1234",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "functional",
      "placement": "body_end",
      "html": "<script>window.intercomSettings={app_id:\"{{app_id}}\"};(function(){var w=window,ic=w.Intercom;if(typeof ic===\"function\"){ic('reattach_activator');ic('update',w.intercomSettings)}else{var d=document,i=function(){i.c(arguments)};i.q=[];i.c=function(args){i.q.push(args)};w.Intercom=i;var s=d.createElement('script');s.async=true;s.src='https://widget.intercom.io/widget/{{app_id}}';var x=d.getElementsByTagName('script')[0];x.parentNode.insertBefore(s,x)}})();</script>"
    }
  },
  {
    "schema": 1,
    "id": "crisp",
    "name": "Crisp Chat",
    "group": "support",
    "order": 200,
    "connection": [
      {
        "key": "website_id",
        "label": "Website ID",
        "placeholder": "00000000-0000-0000-0000-000000000000",
        "pattern": "^[A-Za-z0-9-]{8,64}$"
      }
    ],
    "tag": {
      "consent": "functional",
      "placement": "body_end",
      "html": "<script>window.$crisp=[];window.CRISP_WEBSITE_ID=\"{{website_id}}\";(function(){var d=document,s=d.createElement(\"script\");s.src=\"https://client.crisp.chat/l.js\";s.async=1;d.getElementsByTagName(\"head\")[0].appendChild(s)})();</script>"
    }
  },
  {
    "schema": 1,
    "id": "tawk_to",
    "name": "Tawk.to",
    "group": "support",
    "order": 210,
    "connection": [
      {
        "key": "property_id",
        "label": "Property ID",
        "placeholder": "5f000000000000000000000",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      },
      {
        "key": "widget_id",
        "label": "Widget ID",
        "placeholder": "default",
        "pattern": "^[A-Za-z0-9_-]{1,64}$"
      }
    ],
    "tag": {
      "consent": "functional",
      "placement": "body_end",
      "html": "<script>var Tawk_API=Tawk_API||{},Tawk_LoadStart=new Date();(function(){var s1=document.createElement(\"script\"),s0=document.getElementsByTagName(\"script\")[0];s1.async=true;s1.src='https://embed.tawk.to/{{property_id}}/{{widget_id}}';s1.charset='UTF-8';s1.setAttribute('crossorigin','*');s0.parentNode.insertBefore(s1,s0)})();</script>"
    }
  }
];
