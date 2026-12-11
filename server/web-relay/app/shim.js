/* acsess の台本(段 17-2。2026-11-21。README「JS の URL」)。中継した HTML の head の先頭に差し込む。
 * ページの JS が実行時に作る URL(fetch・XHR・あとから入れる href / src / srcset)を中継の URL に替える。
 * 相対 URL は本当のページの URL(cfg.base)で解く。中継の上の相対(location.origin などで作ったもの)も同じに直す。
 * データの取得は /x?k=f(書き換えずに流す)、読み込みは /x?k=e、移動は /fetch?url= へ。札(cfg.t)は利用者と IP に結び付く。
 * 段 17-3(2026-11-21): location への代入は中継が JS の本文を __kmRelayLoc に向け替える(app/js_rewriter.py)。その受け口もここ。
 * sandbox では document.cookie・localStorage・sessionStorage に触れると例外になり、ページの JS が止まる(Google の検索の確かめなど)。
 * Cookie は「受け付けないブラウザ」と同じ空にし、保存は**このページの中だけ**の入れ物にする。
 */
(function (cfg, win) {
  'use strict';
  var RELAY = cfg.origin;
  var BASE = cfg.base;
  var TOKEN = cfg.t;
  var CHARSET = cfg.cs || '';
  var SKIP = /^(data:|blob:|about:|javascript:|mailto:|tel:|sms:|#)/i;
  // 中継が書き換え済みの URL(相対で書いてある)。もう一度は替えない
  var OWN_RAW = /^\/(fetch|resource|x)\?|^\/post-unsupported(\?|$)/;
  var OWN_PATH = /^\/(fetch|resource|x|post-unsupported|auth|static\/)/;
  var TAG_ATTRS = {
    img: { src: 1, srcset: 1 }, script: { src: 1 }, link: { href: 1, imagesrcset: 1 },
    iframe: { src: 1 }, frame: { src: 1 }, source: { src: 1, srcset: 1 }, video: { src: 1, poster: 1 },
    audio: { src: 1 }, track: { src: 1 }, embed: { src: 1 }, object: { data: 1 }, input: { src: 1 },
    a: { href: 1 }, area: { href: 1 }
  };
  var LINK_INFO = { canonical: 1, alternate: 1, author: 1, help: 1, license: 1, search: 1, next: 1, prev: 1, bookmark: 1, shortlink: 1, me: 1 };

  function abs(u) {
    if (u === null || u === undefined) return null;
    var s = String(u).trim();
    if (s === '' || SKIP.test(s) || OWN_RAW.test(s)) return null;
    var url;
    try { url = new URL(s, BASE); } catch (e) { return null; }
    if (url.origin === RELAY) {
      if (url.pathname === '/' || OWN_PATH.test(url.pathname)) return null;
      try { url = new URL(url.pathname + url.search + url.hash, BASE); } catch (e) { return null; }
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  }

  function viaX(u, kind) {
    var a = abs(u);
    if (a === null) return null;
    var i = a.indexOf('#');
    if (i >= 0) a = a.slice(0, i);
    // 読み込み(e)は元のページの文字コードも渡す(見出しに charset の無い JS をそれで読む)
    var cs = kind === 'e' && CHARSET ? '&c=' + encodeURIComponent(CHARSET) : '';
    return RELAY + '/x?t=' + encodeURIComponent(TOKEN) + '&k=' + kind + cs + '&u=' + encodeURIComponent(a);
  }

  function viaPage(u) {
    var a = abs(u);
    if (a === null) return null;
    var hash = '';
    var i = a.indexOf('#');
    if (i >= 0) { hash = a.slice(i); a = a.slice(0, i); }
    if (hash !== '' && a === BASE.split('#')[0]) return hash;
    return RELAY + '/fetch?url=' + encodeURIComponent(a) + hash;
  }

  // `a.png 1x, b.png 2x`。URL は空白までの続き、末尾のカンマだけが区切り(app/html_rewriter.py の split_srcset と同じ)
  function splitSrcset(v) {
    var out = [];
    var s = String(v);
    var i = 0;
    var n = s.length;
    while (i < n) {
      while (i < n && (/\s/.test(s.charAt(i)) || s.charAt(i) === ',')) i++;
      var start = i;
      while (i < n && !/\s/.test(s.charAt(i))) i++;
      var url = s.slice(start, i);
      var desc = '';
      if (url.charAt(url.length - 1) === ',') {
        url = url.replace(/,+$/, '');
      } else {
        var d = i;
        while (i < n && s.charAt(i) !== ',') i++;
        desc = s.slice(d, i).trim();
      }
      if (url !== '') out.push([url, desc]);
    }
    return out;
  }

  function srcset(v) {
    var parts = splitSrcset(v);
    var changed = false;
    var out = [];
    for (var k = 0; k < parts.length; k++) {
      var made = viaX(parts[k][0], 'e');
      if (made !== null) changed = true;
      out.push(((made === null ? parts[k][0] : made) + ' ' + parts[k][1]).trim());
    }
    return changed ? out.join(', ') : null;
  }

  // 要素の属性 1 つを替えた値(替えないときは null)
  function convert(tag, attr, value, rel) {
    tag = String(tag).toLowerCase();
    attr = String(attr).toLowerCase();
    var map = TAG_ATTRS[tag];
    if (!map || !map[attr]) return null;
    if (tag === 'a' || tag === 'area') return viaPage(value);
    if (attr === 'srcset' || attr === 'imagesrcset') return srcset(value);
    if (tag === 'link') {
      var rels = String(rel || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (rels.length > 0 && rels.every(function (r) { return LINK_INFO[r]; })) return null;
    }
    return viaX(value, 'e');
  }

  // 移動の行き先(中継の URL にできないもの = # だけ・javascript: など・もう中継の URL は、そのまま)
  function navTarget(v) {
    var made = null;
    try { made = viaPage(v); } catch (e) { made = null; }
    return made === null ? String(v) : made;
  }

  // location.search = / location.pathname = は、本当のページの URL に当てて作り直す
  function withPart(part, v) {
    var url = new URL(BASE);
    url[part] = String(v);
    return url.href;
  }

  var lib = { abs: abs, viaX: viaX, viaPage: viaPage, srcset: srcset, convert: convert, navTarget: navTarget, withPart: withPart };
  if (!win || !win.document) return lib;

  // ------------------------------------------------------------------ ここから先はブラウザだけ
  function guard(fn) { try { fn(); } catch (e) { /* 動かない口があっても、ページは止めない */ } }

  // location への代入の受け口(js_rewriter が `location.href = x` を `(…__kmRelayLoc…).href = x` に替える)。読むと本物の値
  guard(function () {
    var loc = {
      assign: function (v) { win.location.assign(navTarget(v)); },
      replace: function (v) { win.location.replace(navTarget(v)); },
      reload: function () { win.location.reload(); },
      toString: function () { return win.location.href; }
    };
    Object.defineProperty(loc, 'href', {
      get: function () { return win.location.href; },
      set: function (v) { win.location.href = navTarget(v); }
    });
    Object.defineProperty(loc, 'search', {
      get: function () { return win.location.search; },
      set: function (v) { win.location.href = navTarget(withPart('search', v)); }
    });
    Object.defineProperty(loc, 'pathname', {
      get: function () { return win.location.pathname; },
      set: function (v) { win.location.href = navTarget(withPart('pathname', v)); }
    });
    Object.defineProperty(win, '__kmRelayLoc', { value: loc, configurable: false, enumerable: false, writable: false });
  });

  // Cookie: sandbox では読み書きが例外になる。「Cookie を受け付けないブラウザ」と同じく、読むと空・書いても残らない
  guard(function () {
    var proto = win.Document && win.Document.prototype;
    if (!proto) return;
    Object.defineProperty(proto, 'cookie', {
      configurable: true, enumerable: true,
      get: function () { return ''; },
      set: function () { /* 残さない(中継は相手へ Cookie を送らない) */ }
    });
  });

  // localStorage・sessionStorage: 例外になるときだけ、このページの中だけの入れ物に替える(移動すれば消える)
  function memoryStorage() {
    var data = {};
    var has = function (k) { return Object.prototype.hasOwnProperty.call(data, k); };
    var store = {
      getItem: function (k) { k = String(k); return has(k) ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); },
      removeItem: function (k) { delete data[String(k)]; },
      clear: function () { data = {}; },
      key: function (i) { var keys = Object.keys(data); return i >= 0 && i < keys.length ? keys[i] : null; }
    };
    Object.defineProperty(store, 'length', { get: function () { return Object.keys(data).length; } });
    return store;
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    guard(function () {
      var works = false;
      try { works = !!win[name]; } catch (e) { works = false; }
      if (works) return;
      var store = memoryStorage();
      Object.defineProperty(win, name, { configurable: true, enumerable: true, get: function () { return store; } });
    });
  });

  guard(function () {
    var nativeFetch = win.fetch;
    if (typeof nativeFetch !== 'function') return;
    win.fetch = function (input, init) {
      try {
        var isReq = typeof win.Request === 'function' && input instanceof win.Request;
        var raw = isReq ? input.url : (input && typeof input === 'object' && 'href' in input ? input.href : input);
        var made = viaX(raw, 'f');
        if (made !== null) {
          var opts = {};
          if (isReq) {
            opts = { method: input.method, headers: input.headers, redirect: input.redirect, signal: input.signal };
          }
          if (init) { for (var key in init) { opts[key] = init[key]; } }
          opts.credentials = 'omit';
          opts.mode = 'cors';
          var method = String(opts.method || 'GET').toUpperCase();
          if (isReq && !(init && 'body' in init) && method !== 'GET' && method !== 'HEAD') {
            return input.clone().arrayBuffer().then(function (buf) {
              opts.body = buf;
              return nativeFetch.call(win, made, opts);
            });
          }
          return nativeFetch.call(win, made, opts);
        }
      } catch (e) { /* 下で元のまま */ }
      return nativeFetch.apply(win, arguments);
    };
  });

  guard(function () {
    var proto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
    if (!proto) return;
    var nativeOpen = proto.open;
    proto.open = function () {
      var args = Array.prototype.slice.call(arguments);
      try {
        var made = viaX(args[1], 'f');
        if (made !== null) args[1] = made;
      } catch (e) { /* 元のまま */ }
      return nativeOpen.apply(this, args);
    };
    var wc = Object.getOwnPropertyDescriptor(proto, 'withCredentials');
    if (wc && wc.set) {
      Object.defineProperty(proto, 'withCredentials', {
        configurable: true, enumerable: wc.enumerable, get: wc.get,
        set: function () { wc.set.call(this, false); }
      });
    }
  });

  var nativeSetAttribute = win.Element.prototype.setAttribute;
  function relOf(el) { return el.getAttribute ? el.getAttribute('rel') : ''; }

  guard(function () {
    win.Element.prototype.setAttribute = function (name, value) {
      try {
        var made = convert(this.tagName || '', name, value, relOf(this));
        if (made !== null) return nativeSetAttribute.call(this, name, made);
      } catch (e) { /* 元のまま */ }
      return nativeSetAttribute.apply(this, arguments);
    };
  });

  // 属性の setter(img.src = … など)。読むときは元の getter(中継の URL が返る)
  var PROPS = [
    ['HTMLImageElement', 'src'], ['HTMLImageElement', 'srcset'], ['HTMLScriptElement', 'src'],
    ['HTMLLinkElement', 'href'], ['HTMLIFrameElement', 'src'], ['HTMLFrameElement', 'src'],
    ['HTMLSourceElement', 'src'], ['HTMLSourceElement', 'srcset'], ['HTMLMediaElement', 'src'],
    ['HTMLVideoElement', 'poster'], ['HTMLTrackElement', 'src'], ['HTMLEmbedElement', 'src'],
    ['HTMLObjectElement', 'data'], ['HTMLInputElement', 'src'],
    ['HTMLAnchorElement', 'href'], ['HTMLAreaElement', 'href']
  ];
  PROPS.forEach(function (pair) {
    guard(function () {
      var ctor = win[pair[0]];
      if (!ctor) return;
      var d = Object.getOwnPropertyDescriptor(ctor.prototype, pair[1]);
      if (!d || !d.set) return;
      Object.defineProperty(ctor.prototype, pair[1], {
        configurable: true, enumerable: d.enumerable, get: d.get,
        set: function (v) {
          var made = null;
          try { made = convert(this.tagName || '', pair[1], v, relOf(this)); } catch (e) { made = null; }
          d.set.call(this, made === null ? v : made);
        }
      });
    });
  });

  guard(function () {
    var nativeOpenWindow = win.open;
    if (typeof nativeOpenWindow !== 'function') return;
    win.open = function () {
      var args = Array.prototype.slice.call(arguments);
      try {
        var made = viaPage(args[0]);
        if (made !== null) args[0] = made;
      } catch (e) { /* 元のまま */ }
      return nativeOpenWindow.apply(win, args);
    };
  });

  // 解析の送信は中継しない(送ったことにして捨てる)
  guard(function () {
    if (win.Navigator && win.Navigator.prototype && 'sendBeacon' in win.Navigator.prototype) {
      Object.defineProperty(win.Navigator.prototype, 'sendBeacon', {
        configurable: true, writable: true, value: function () { return true; }
      });
    }
  });

  // innerHTML・insertAdjacentHTML・document.write などで入ったもの(setter を通らない)を、入った直後に直す
  function fixElement(el) {
    if (!el || el.nodeType !== 1) return;
    var tag = String(el.tagName || '').toLowerCase();
    var map = TAG_ATTRS[tag];
    if (!map) return;
    for (var attr in map) {
      if (el.hasAttribute(attr)) {
        var value = el.getAttribute(attr);
        var made = convert(tag, attr, value, relOf(el));
        if (made !== null && made !== value) nativeSetAttribute.call(el, attr, made);
      }
    }
  }
  var SELECTOR = Object.keys(TAG_ATTRS).join(',');
  function fixTree(node) {
    if (!node || node.nodeType !== 1) return;
    fixElement(node);
    if (node.querySelectorAll) {
      var list = node.querySelectorAll(SELECTOR);
      for (var i = 0; i < list.length; i++) fixElement(list[i]);
    }
  }
  guard(function () {
    var observer = new win.MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        if (rec.type === 'attributes') {
          fixElement(rec.target);
        } else {
          for (var j = 0; j < rec.addedNodes.length; j++) fixTree(rec.addedNodes[j]);
        }
      }
    });
    observer.observe(win.document.documentElement, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['src', 'srcset', 'href', 'poster', 'data', 'imagesrcset']
    });
  });

  return lib;
})(__KM_RELAY_CONFIG__, typeof window !== 'undefined' ? window : null);
