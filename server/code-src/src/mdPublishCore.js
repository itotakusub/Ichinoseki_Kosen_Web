/*
 * /code/ から Markdown の記事を書く(段 22-2。2026-11-25)の、純粋な部分。画面と送り先は mdPublish.js。
 * node で試す(src/scripts/js/md-publish.test.js)。
 *
 * 段 22-3(2026-11-25)から、記事はワークスペース(複数の md と画像)。**結び付けるのはフォルダ**(根でもよい)。
 * フォルダの中の md と画像が、同じ相対パスでワークスペースのファイルになる。サーバーの決まり(lib/md-articles.php)に合わせる:
 *   - slug は英小文字・数字・ハイフンで 64 字まで(両端はハイフン以外)
 *   - 使うのは .md・.markdown と PNG・JPEG・GIF・WebP。先頭が . の段(.obsidian/ など)と __MACOSX は使わない
 *   - パスは 255 字・16 段まで。md は 1MB・画像は 10MB まで
 *   - md の中身は BOM を外し改行を LF にしたもの。その sha256 がぶつかりの印
 */

/** 結び付けを置くファイル(プロジェクトの根。プロジェクトと一緒にサーバーへ同期される) */
export const BINDINGS_FILE = 'km-articles.json';

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** ワークスペースに上げられる画像(拡張子 → 種類) */
export const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MD_MAX_BYTES = 1024 * 1024;
const IMAGE_NAME_MAX = 100;
const PATH_MAX = 255;
const DEPTH_MAX = 16;
/** 根の結び付けの書き方(km-articles.json の鍵) */
const ROOT_KEY = './';

/** 名前から slug の候補(使えない字はハイフン)。作れなければ '' */
export function slugFromName(path) {
  const base = String(path).replace(/\/+$/, '').split('/').pop().replace(/\.[^.]*$/, '');
  const slug = base.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return SLUG_PATTERN.test(slug) ? slug : '';
}

/** md の先頭の # 見出し(題の既定。サーバーの km_md_first_heading と同じ) */
export function firstHeading(source) {
  const m = /^#[ \t]+(.+?)[ \t#]*$/m.exec(String(source));
  return m ? m[1].trim() : '';
}

/** サーバーと同じ形の md の中身(先頭の BOM を外し、改行を LF に) */
export function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 画像の最後の名前が使えるか。使えれば名前、だめなら null */
export function imageName(path) {
  const name = String(path).split('/').pop() ?? '';
  if (name === '' || name.startsWith('.') || [...name].length > IMAGE_NAME_MAX || /[\u0000-\u001f\u007f\\]/.test(name)) {
    return null;
  }
  const dot = name.lastIndexOf('.');
  return dot > 0 && IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ? name : null;
}

/** ワークスペースの中の相対パス → 'md'・'image'、使わないものは null(サーバーの km_md_ws_normalize と同じ選び方) */
export function wsKind(rel) {
  const path = String(rel);
  if (path === '' || path.length > PATH_MAX || /[\u0000-\u001f\u007f\\]/.test(path)) {
    return null;
  }
  const segments = path.split('/');
  if (segments.length > DEPTH_MAX || segments.some((s) => s === '' || s === '.' || s === '..' || s.startsWith('.') || s === '__MACOSX')) {
    return null;
  }
  if (/\.(md|markdown)$/i.test(path)) {
    return 'md';
  }
  return imageName(path) !== null ? 'image' : null;
}

/** フォルダの書き方をそろえる: 根は ''、ほかは 'a/b/'(斜線で終わる)。だめなら null */
export function cleanFolder(folder) {
  let f = String(folder ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (f === '' || f === '.' || f === ROOT_KEY) {
    return '';
  }
  if (!f.endsWith('/')) {
    f += '/';
  }
  const segments = f.slice(0, -1).split('/');
  if (f.length > 300 || segments.some((s) => s === '' || s === '.' || s === '..' || /[\u0000-\u001f\u007f]/.test(s))) {
    return null;
  }
  return f;
}

/**
 * km-articles.json を読む。workspaces はフォルダ → {slug}(壊れたもの・決まりに合わないものは除く)。
 * legacy は段 22-2 の 1 ファイルの結び付け(articles)の数(「結び付け直してください」と知らせる)
 */
export function parseBindings(text) {
  const workspaces = new Map();
  let data;
  try {
    data = JSON.parse(String(text));
  } catch {
    return { workspaces, legacy: 0 };
  }
  const list = data && typeof data === 'object' && data.workspaces && typeof data.workspaces === 'object' ? data.workspaces : {};
  for (const [key, value] of Object.entries(list)) {
    const folder = cleanFolder(key);
    const slug = value?.slug;
    if (folder !== null && typeof slug === 'string' && SLUG_PATTERN.test(slug)) {
      workspaces.set(folder, { slug });
    }
  }
  const legacy = data && typeof data === 'object' && data.articles && typeof data.articles === 'object' ? Object.keys(data.articles).length : 0;
  return { workspaces, legacy };
}

/** km-articles.json に書く形(フォルダの順・同じ中身なら同じ文字)。段 22-2 の articles は書かない(読み替えない) */
export function serializeBindings(map) {
  const workspaces = {};
  for (const folder of [...map.keys()].sort()) {
    workspaces[folder === '' ? ROOT_KEY : folder] = { slug: map.get(folder).slug };
  }
  return `${JSON.stringify({ about: 'Web Code Editor: Markdown のワークスペースとの結び付け(フォルダ → html.<サイト>/md/<slug>/)', workspaces }, null, 2)}\n`;
}

/**
 * プロジェクトのパスが、どの結び付けのフォルダの中か(いちばん深いもの)。中でなければ null。
 * 結び付けのファイル自身と、使わないもの(wsKind が null)も null
 * @returns {{folder: string, slug: string, rel: string, kind: 'md'|'image'}|null}
 */
export function bindingFor(map, path) {
  const p = String(path);
  if (p === BINDINGS_FILE) {
    return null;
  }
  let best = null;
  for (const [folder, b] of map) {
    if ((folder === '' || p.startsWith(folder)) && (best === null || folder.length > best.folder.length)) {
      best = { folder, slug: b.slug };
    }
  }
  if (best === null) {
    return null;
  }
  const rel = p.slice(best.folder.length);
  const kind = wsKind(rel);
  return kind === null ? null : { ...best, rel, kind };
}

/** 同じワークスペースに結び付いたほかのフォルダ */
export function boundElsewhere(map, folder, slug) {
  for (const [f, b] of map) {
    if (f !== folder && b.slug === slug) {
      return f;
    }
  }
  return null;
}

/** フォルダの中で使うファイル(プロジェクトのパスの一覧から)。相対パス → プロジェクトのパス。ほかの結び付けのフォルダの中は除く */
export function folderFiles(map, folder, paths) {
  const out = new Map();
  for (const p of paths) {
    const b = bindingFor(map, p);
    if (b && b.folder === folder) {
      out.set(b.rel, p);
    }
  }
  return out;
}

/**
 * 手元とサーバーの違い。local・remote は相対パス → sha256
 * @returns {{upload: string[], download: string[], localOnly: string[], remoteOnly: string[], same: number}}
 *   upload = 手元にあってサーバーと違う(サーバーに無いものも)・download = サーバーにあって手元と違う(手元に無いものも)
 */
export function planSync(local, remote) {
  const upload = [];
  const download = [];
  const localOnly = [];
  const remoteOnly = [];
  let same = 0;
  for (const [rel, sha] of local) {
    if (!remote.has(rel)) {
      upload.push(rel);
      localOnly.push(rel);
    } else if (remote.get(rel) === sha) {
      same++;
    } else {
      upload.push(rel);
      download.push(rel);
    }
  }
  for (const rel of remote.keys()) {
    if (!local.has(rel)) {
      download.push(rel);
      remoteOnly.push(rel);
    }
  }
  const order = (list) => list.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { upload: order(upload), download: order(download), localOnly: order(localOnly), remoteOnly: order(remoteOnly), same };
}

/** 送る順: md を先に(本文が先に届く)、画像はあと。それぞれパスの順 */
export function uploadOrder(rels) {
  return [...rels].sort((a, b) => {
    const ka = wsKind(a) === 'md' ? 0 : 1;
    const kb = wsKind(b) === 'md' ? 0 : 1;
    return ka - kb || (a < b ? -1 : a > b ? 1 : 0);
  });
}

/** パスを含む結び付けのフォルダ(いちばん深いもの)。無ければ null。@returns {{folder: string, slug: string}|null} */
export function containing(map, path) {
  let best = null;
  for (const [folder, b] of map) {
    if ((folder === '' || String(path).startsWith(folder)) && (best === null || folder.length > best.folder.length)) {
      best = { folder, slug: b.slug };
    }
  }
  return best;
}

/**
 * 名前を変えた(ファイルかフォルダ)ときの、ワークスペースの中の移り先。from・to はプロジェクトのパス、remoteRels は from の側の相対パスの一覧。
 * 同じ結び付けの中なら pairs(元 → 先)。別の結び付け・外へ出た・使えない名前になったものは gone(元で消す)
 * @returns {{pairs: Array<[string, string]>, gone: string[]}}
 */
export function renamePairs(map, from, to, remoteRels) {
  const a = containing(map, from);
  if (!a || from === BINDINGS_FILE) {
    return { pairs: [], gone: [] };
  }
  const relA = String(from).slice(a.folder.length);
  const matches = [...remoteRels].filter((r) => r === relA || r.startsWith(`${relA}/`));
  const b = containing(map, to);
  if (!b || b.folder !== a.folder) {
    return { pairs: [], gone: matches };
  }
  const relB = String(to).slice(b.folder.length);
  const pairs = [];
  const gone = [];
  for (const r of matches) {
    const next = relB + r.slice(relA.length);
    if (wsKind(next) === null) {
      gone.push(r);
    } else if (next !== r) {
      pairs.push([r, next]);
    }
  }
  return { pairs, gone };
}
/** ファイルかフォルダを消したとき、ワークスペースで消えるもの(相対パス)。remoteRels はそのワークスペースの一覧 */
export function removedRels(map, path, remoteRels) {
  const a = containing(map, path);
  if (!a || path === BINDINGS_FILE) {
    return [];
  }
  const rel = String(path).slice(a.folder.length);
  return [...remoteRels].filter((r) => r === rel || r.startsWith(`${rel}/`));
}
/** ワークスペースのページの URL(サーバーの km_md_ws_url と同じ。入口は /md/<slug>/、英語の入口は ?lang=en) */
export function pageUrl(htmlOrigin, slug, rel, entry) {
  const base = `${String(htmlOrigin).replace(/\/+$/, '')}/md/${slug}/`;
  if (!rel || (entry && rel === entry)) {
    return base;
  }
  if (entry && rel === `en/${entry}`) {
    return `${base}?lang=en`;
  }
  return base + String(rel).split('/').map(encodeURIComponent).join('/');
}

/** 記事の URL(入口。サーバーの km_md_url と同じ) */
export function articleUrl(htmlOrigin, slug, lang) {
  return `${String(htmlOrigin).replace(/\/+$/, '')}/md/${slug}/${lang === 'en' ? '?lang=en' : ''}`;
}

/** 次に送るまでの待ち(ミリ秒)。打つのを止めて 1.5 秒・前に送ってから最短 2 秒 */
export function sendDelay(now, lastSentAt) {
  return Math.max(1500, 2000 - (now - lastSentAt));
}

/** 失敗のあとに送り直すまで(5 秒から倍に・1 分まで) */
export function retryDelay(failures) {
  return Math.min(60000, 5000 * 2 ** Math.max(0, Math.min(failures, 8) - 1));
}

/** まとめて送るときの間(nginx の km_md は 1 分 120・まとめて 60。40 本を超えたら 0.55 秒おき) */
export function bulkPause(index) {
  return index < 40 ? 0 : 550;
}
