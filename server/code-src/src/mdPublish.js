/*
 * /code/ で書いた Markdown を、そのまま記事(html.<本体>/md/<slug>/)にする(段 22-2。2026-11-25)。
 *
 * 利用者の決め: **書けるのは管理者だけ**・書くと数秒で記事にも、開いている記事の画面にも入る。
 * 段 22-3(2026-11-25)から、記事はワークスペース(複数の md と画像)で、**結び付けるのはフォルダ**(根でもよい):
 *   - 起こすときに口(api/md-publish.php)へ「書けるか」を聞き、**管理者でなければ何も登録しない**(コマンドも帯も出さない)
 *   - 結び付け(フォルダ → ワークスペースの slug)はプロジェクトの根の km-articles.json(プロジェクトと一緒に同期される)。
 *     段 22-2 の 1 ファイルの結び付けは読み替えず、「結び付け直してください」と知らせる
 *   - 結び付けるときに、手元のフォルダとワークスペースを比べ、違えば「このフォルダで上書き」か「取り込む」かを聞く
 *   - フォルダの中の md を書くと、1.5 秒待ってそのファイルだけ送る(同時に 1 本・最短 2 秒おき)。保存を待たない。
 *     ほかの所で変わっていれば(409)自動を止め、どちらを使うかを聞く
 *   - 画像を置く・差し替えると、変わったものだけ送る。消す・名前を変えると、サーバーでも消す(確かめてから)・名前を変える
 *   - まとめて送るときは描き直しを後回しにして(defer)、最後に 1 回描く(render)
 * 開いている記事の画面は、記事の側の live.js が追いかける(src/html-host/md-live.js)。純粋な部分は mdPublishCore.js
 */
import { ExtensionHostKind, registerExtension } from '@codingame/monaco-vscode-api/extensions';
import { absPath, relPath } from './paths.js';
import {
  BINDINGS_FILE, bindingFor, boundElsewhere, bulkPause, cleanFolder, containing, firstHeading, folderFiles, IMAGE_MAX_BYTES, IMAGE_TYPES, MD_MAX_BYTES,
  normalizeText, pageUrl, parseBindings, planSync, removedRels, renamePairs, retryDelay, sendDelay, serializeBindings, SLUG_PATTERN, slugFromName,
  uploadOrder, wsKind,
} from './mdPublishCore.js';

const API = '/api/md-publish.php';
/** 最後に合わせた中身の印を覚える場所(localStorage の鍵の頭。後ろは slug:フォルダ) */
const KNOWN_PREFIX = 'km-md-known:';

const TEXT = {
  ja: {
    category: 'Markdown のワークスペース',
    bind: 'このフォルダをワークスペースに結び付ける…',
    open: '記事を開く',
    pull: 'ワークスペースを取り込む',
    push: 'いまワークスペースへ送る',
    unbind: '結び付けを外す',
    entry: '入口(最初に出すページ)を選ぶ…',
    menu: 'ワークスペースのメニュー…',
    notInFolder: 'フォルダかその中のファイルを選んでから使ってください',
    notBound: 'このファイルのフォルダは、まだワークスペースに結び付いていません',
    pickFolder: '結び付けるフォルダを選んでください(中の md と画像が、同じパスでワークスペースになります)',
    root: '(プロジェクトの根)',
    pickArticle: '結び付けるワークスペースを選んでください',
    newArticle: '$(add) 新しいワークスペースを作る…',
    slugPrompt: 'URL の名前(slug。英小文字・数字・ハイフン。html.<サイト>/md/<slug>/)',
    slugBad: '英小文字・数字・ハイフンで 64 字まで(両端はハイフン以外)にしてください',
    slugUsed: 'その名前はもう使われています',
    titlePrompt: '題(空なら入口の最初の # 見出し)',
    pickVisibility: '誰に見せますか',
    signedIn: 'サインインした人だけ',
    everyone: '誰でも',
    differs: (slug, plan) => `ワークスペース「${slug}」と、このフォルダが違います(手元だけ ${plan.localOnly.length}・サーバーだけ ${plan.remoteOnly.length}・中身が違う ${plan.upload.length - plan.localOnly.length})。どちらを使いますか?`,
    useMine: (n) => `このフォルダで上書き${n > 0 ? `(サーバーだけの ${n} 個は消える)` : ''}`,
    useTheirs: 'ワークスペースを取り込む(フォルダへ書く)',
    pullAsk: (n) => `手元と違う ${n} 個を、ワークスペースの中身で書き換えます。よろしいですか?`,
    pullYes: '書き換える',
    nothing: '手元とワークスペースは同じです',
    conflict: (slug, rel) => `ワークスペース「${slug}」の ${rel} が、ほかの所(管理画面やほかの窓)で変わっています。自動で送るのを止めました。`,
    keepMine: 'この中身で上書き',
    takeTheirs: 'サーバーの中身を取り込む',
    deleteAsk: (slug, list) => `ワークスペース「${slug}」からも消しますか?(${list.slice(0, 5).join('、')}${list.length > 5 ? ` ほか ${list.length - 5}` : ''})`,
    deleteYes: 'サーバーでも消す',
    deleteNo: '手元だけ',
    takenOver: (folder) => `このワークスペースは ${folder || '(根)'} にも結び付いていました。そちらは外しました`,
    tooBig: (path) => `大きすぎるので送りませんでした: ${path}`,
    bound: (slug) => `ワークスペース「${slug}」に結び付けました。書くと数秒で記事に入ります`,
    unbound: '結び付けを外しました(ワークスペースは消えません)',
    legacy: 'km-articles.json に段 22-2 の 1 ファイルの結び付けがあります。記事はワークスペースになったので、フォルダを結び付け直してください(右クリック →「このフォルダをワークスペースに結び付ける」)',
    notAdmin: 'ワークスペースを書けるのは管理者だけです(サインインし直すと直ることがあります)',
    failedPrefix: 'ワークスペースへ送れませんでした',
    sendingMany: (slug) => `ワークスペース「${slug}」へ送っています`,
    pullingMany: (slug) => `ワークスペース「${slug}」を取り込んでいます`,
    doneMany: (n) => `${n} 個を送りました`,
    pulledMany: (n) => `${n} 個を取り込みました`,
    entryAuto: (cur) => `自動で決める${cur ? `(いまは ${cur})` : ''}`,
    entrySaved: (e) => `入口を ${e || '自動'} にしました`,
    state: {
      synced: '保存済み', pending: '書きかけ', sending: '送信中', failed: '送れない', conflict: 'ぶつかり', stopped: '止めた',
    },
    item: (slug, state) => `ワークスペース: ${slug} · ${state}`,
    bindItem: 'ワークスペースに結び付ける',
    missingNote: 'このページで出せなかったもの',
  },
  en: {
    category: 'Markdown Workspace',
    bind: 'Bind This Folder to a Workspace…',
    open: 'Open the Article',
    pull: 'Load the Workspace',
    push: 'Send to the Workspace Now',
    unbind: 'Unbind',
    entry: 'Choose the Entry Page…',
    menu: 'Workspace Menu…',
    notInFolder: 'Select a folder or a file in it first',
    notBound: 'This folder is not bound to a workspace yet',
    pickFolder: 'Choose a folder to bind (its .md files and images become the workspace, with the same paths)',
    root: '(project root)',
    pickArticle: 'Choose a workspace to bind',
    newArticle: '$(add) New workspace…',
    slugPrompt: 'URL name (slug: a-z, 0-9 and hyphens; html.<site>/md/<slug>/)',
    slugBad: 'Use a-z, 0-9 and hyphens, up to 64 characters (not starting or ending with a hyphen)',
    slugUsed: 'That name is already used',
    titlePrompt: 'Title (empty = the first # heading of the entry page)',
    pickVisibility: 'Who can see it?',
    signedIn: 'Signed-in users only',
    everyone: 'Everyone',
    differs: (slug, plan) => `The workspace "${slug}" differs from this folder (local only ${plan.localOnly.length}, server only ${plan.remoteOnly.length}, changed ${plan.upload.length - plan.localOnly.length}). Which one should be kept?`,
    useMine: (n) => `Overwrite with this folder${n > 0 ? ` (deletes ${n} server-only files)` : ''}`,
    useTheirs: 'Load the workspace into this folder',
    pullAsk: (n) => `${n} local files differ and will be replaced with the workspace contents. Continue?`,
    pullYes: 'Replace',
    nothing: 'The folder and the workspace are the same',
    conflict: (slug, rel) => `${rel} in "${slug}" was changed elsewhere (the admin screen or another window). Automatic sending is paused.`,
    keepMine: 'Overwrite with this',
    takeTheirs: 'Load the server version',
    deleteAsk: (slug, list) => `Also delete from the workspace "${slug}"? (${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''})`,
    deleteYes: 'Delete on the server too',
    deleteNo: 'Only here',
    takenOver: (folder) => `This workspace was bound to ${folder || '(root)'}. That binding has been removed`,
    tooBig: (path) => `Not sent (too large): ${path}`,
    bound: (slug) => `Bound to "${slug}". Changes reach the article in a few seconds`,
    unbound: 'Unbound (the workspace is not deleted)',
    legacy: 'km-articles.json has single-file bindings from before. Articles are now workspaces, so please bind the folder again (right-click → "Bind This Folder to a Workspace")',
    notAdmin: 'Only administrators can write workspaces (signing in again may help)',
    failedPrefix: 'Could not send to the workspace',
    sendingMany: (slug) => `Sending to "${slug}"`,
    pullingMany: (slug) => `Loading "${slug}"`,
    doneMany: (n) => `Sent ${n} files`,
    pulledMany: (n) => `Loaded ${n} files`,
    entryAuto: (cur) => `Automatic${cur ? ` (now ${cur})` : ''}`,
    entrySaved: (e) => `Entry page set to ${e || 'automatic'}`,
    state: {
      synced: 'Saved', pending: 'Editing', sending: 'Sending', failed: 'Failed', conflict: 'Conflict', stopped: 'Stopped',
    },
    item: (slug, state) => `Workspace: ${slug} · ${state}`,
    bindItem: 'Bind to a workspace',
    missingNote: 'Not shown on this page',
  },
};

const ICONS = { synced: 'cloud', pending: 'cloud-upload', sending: 'sync~spin', failed: 'error', conflict: 'warning', stopped: 'circle-slash' };

/** 口へ送る(FormData・CSRF の札)。応答は {status, body}。届かなければ status 0。429 は少し待って 2 回まで聞き直す */
function makePost(csrf) {
  const once = async (fields, file) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) {
      form.append(k, v);
    }
    if (file) {
      form.append('image', file.blob, file.name);
    }
    let response;
    try {
      response = await fetch(API, { method: 'POST', body: form, credentials: 'same-origin', headers: { 'X-KM-CSRF': csrf } });
    } catch {
      return { status: 0, body: {} };
    }
    let body = {};
    try {
      body = await response.json();
    } catch {
      // 本文の無い応答(nginx の 413・429 など)
    }
    return { status: response.status, body: body && typeof body === 'object' ? body : {} };
  };
  return async (fields, file = null) => {
    let got = await once(fields, file);
    for (const wait of [5000, 20000]) {
      if (got.status !== 429) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      got = await once(fields, file);
    }
    return got;
  };
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const failure = (got) => Object.assign(new Error(String(got.body.message ?? got.status)), { status: got.status });

/**
 * @param {{lang: 'ja'|'en', csrf: string, signedIn: boolean, listFiles: () => string[]}} ctx listFiles はプロジェクトのすべてのパス
 * @returns 管理者でなければ null(何も登録しない)
 */
export async function registerMdPublish({ lang, csrf, signedIn, listFiles }) {
  if (!signedIn || !csrf) {
    return null;
  }
  const post = makePost(csrf);
  // 学校の網で大勢がいっせいに開くと、入口の回数(nginx の km_md)に当たることがある。そのときだけ少し待って聞き直す
  let first = await post({ action: 'state' });
  for (const wait of [5000, 20000]) {
    if (first.status !== 0 && first.status !== 503) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
    first = await post({ action: 'state' });
  }
  if (first.status !== 200 || first.body.canPublish !== true) {
    return null;
  }
  const htmlOrigin = (() => {
    try {
      const url = new URL(String(first.body.htmlOrigin ?? ''));
      return url.protocol === 'https:' ? url.origin : null;
    } catch {
      return null;
    }
  })();
  let articles = Array.isArray(first.body.articles) ? first.body.articles : [];
  const t = TEXT[lang] ?? TEXT.ja;
  const paths = () => {
    try {
      return typeof listFiles === 'function' ? listFiles() : [];
    } catch {
      return [];
    }
  };

  const reg = registerExtension({
    name: 'km-md-publish',
    publisher: 'ito4',
    displayName: t.category,
    version: '2.0.0',
    engines: { vscode: '*' },
    contributes: {
      commands: [
        { command: 'km.md.bind', title: t.bind, category: t.category },
        { command: 'km.md.open', title: t.open, category: t.category, icon: '$(globe)' },
        { command: 'km.md.pull', title: t.pull, category: t.category },
        { command: 'km.md.push', title: t.push, category: t.category },
        { command: 'km.md.entry', title: t.entry, category: t.category },
        { command: 'km.md.unbind', title: t.unbind, category: t.category },
        { command: 'km.md.menu', title: t.menu, category: t.category },
      ],
      menus: {
        'editor/title': [{ command: 'km.md.open', when: 'resourceExtname == .md', group: 'navigation@91' }],
        'explorer/context': [{ command: 'km.md.bind', when: 'explorerResourceIsFolder || resourceExtname == .md', group: '9_km@3' }],
      },
    },
  }, ExtensionHostKind.LocalProcess, { system: true });
  const vscode = await reg.getApi();

  /** フォルダ → {slug}(km-articles.json) */
  let bindings = new Map();
  let legacyShown = false;
  /** フォルダ → ワークスペースの覚え {slug, remote: Map(相対 → sha256)|null, notes: Map(相対 → メモ), entry, chosenEntry} */
  const spaces = new Map();
  /** プロジェクトのパス → 送る状態 */
  const states = new Map();
  /** 画像のハッシュの覚え(パス → {mtime, size, sha256}) */
  const shaCache = new Map();

  const uriOf = (path) => vscode.Uri.file(absPath(path));
  const isMd = (path) => typeof path === 'string' && /\.(md|markdown)$/i.test(path);

  async function loadBindings() {
    let parsed = { workspaces: new Map(), legacy: 0 };
    try {
      const bytes = await vscode.workspace.fs.readFile(uriOf(BINDINGS_FILE));
      parsed = parseBindings(new TextDecoder().decode(bytes));
    } catch {
      // まだ無い
    }
    bindings = parsed.workspaces;
    if (parsed.legacy > 0 && bindings.size === 0 && !legacyShown) {
      legacyShown = true;
      vscode.window.showInformationMessage(t.legacy);
    }
    for (const [folder, sp] of [...spaces]) {
      if (bindings.get(folder)?.slug !== sp.slug) {
        spaces.delete(folder);
      }
    }
    for (const [path, st] of [...states]) {
      const b = bindingFor(bindings, path);
      if (!b || b.slug !== st.slug || b.folder !== st.folder) {
        clearTimeout(st.timer);
        states.delete(path);
      }
    }
    render();
  }

  async function saveBindings() {
    await vscode.workspace.fs.writeFile(uriOf(BINDINGS_FILE), new TextEncoder().encode(serializeBindings(bindings)));
  }

  /** ワークスペースの一覧を聞く(force でなければ覚えたもの) */
  async function space(folder, force = false) {
    const b = bindings.get(folder);
    if (!b) {
      return null;
    }
    let sp = spaces.get(folder);
    if (!sp || sp.slug !== b.slug) {
      sp = { slug: b.slug, folder, remote: null, notes: new Map(), entry: null, chosenEntry: '', known: null };
      spaces.set(folder, sp);
    }
    if (sp.remote === null || force) {
      const got = await post({ action: 'manifest', slug: b.slug });
      if (got.status !== 200) {
        throw failure(got);
      }
      applyManifest(sp, got.body);
    }
    return sp;
  }

  /**
   * 最後に手元とサーバーで合わせた中身の印(相対パス → sha256)。このブラウザに覚える(再読み込みのあとも、ほかの所で変わったことに気づくため)。
   * 知らないファイルでサーバーと手元が違えば、上書きせずに聞く
   */
  function knownOf(sp) {
    if (!sp.known) {
      try {
        const saved = JSON.parse(localStorage.getItem(KNOWN_PREFIX + sp.slug + ':' + sp.folder) || '{}');
        sp.known = new Map(Object.entries(saved && typeof saved === 'object' ? saved : {}).filter(([, v]) => typeof v === 'string'));
      } catch {
        sp.known = new Map();
      }
    }
    return sp.known;
  }

  function setKnown(sp, rel, sha) {
    const known = knownOf(sp);
    sha === null ? known.delete(rel) : known.set(rel, sha);
    try {
      localStorage.setItem(KNOWN_PREFIX + sp.slug + ':' + sp.folder, JSON.stringify(Object.fromEntries(known)));
    } catch {
      // 覚えられなければ、このページの間だけ
    }
  }

  function applyManifest(sp, body) {
    sp.remote = new Map();
    sp.notes = new Map();
    for (const [rel, f] of Object.entries(body.files ?? {})) {
      if (f && typeof f.sha256 === 'string') {
        sp.remote.set(rel, f.sha256);
        if (Array.isArray(f.notes) && f.notes.length > 0) {
          sp.notes.set(rel, f.notes.filter((n) => typeof n === 'string').slice(0, 20));
        }
      }
    }
    sp.entry = typeof body.entry === 'string' ? body.entry : null;
    sp.chosenEntry = typeof body.chosenEntry === 'string' ? body.chosenEntry : '';
  }

  function stateOf(path) {
    const b = bindingFor(bindings, path);
    if (!b) {
      return null;
    }
    let st = states.get(path);
    if (!st) {
      st = {
        folder: b.folder, slug: b.slug, rel: b.rel, kind: b.kind, status: 'synced', message: '',
        timer: 0, inflight: false, again: false, lastSentAt: 0, failures: 0,
      };
      states.set(path, st);
    }
    return st;
  }

  // ---- 下の帯 ----
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
  function activePath() {
    const uri = vscode.window.activeTextEditor?.document?.uri;
    return uri && uri.scheme === 'file' ? relPath(uri.path) : null;
  }
  function render() {
    const path = activePath();
    const b = path ? bindingFor(bindings, path) : null;
    if (!b) {
      if (isMd(path)) {
        item.text = `$(link) ${t.bindItem}`;
        item.tooltip = t.bind;
        item.command = 'km.md.bind';
        item.show();
      } else {
        item.hide();
      }
      return;
    }
    const st = states.get(path);
    const status = st?.status ?? 'synced';
    item.text = `$(${ICONS[status] ?? 'cloud'}) ${t.item(b.slug, t.state[status] ?? status)}`;
    const notes = spaces.get(b.folder)?.notes.get(b.rel) ?? [];
    const lines = [st?.message ?? '', notes.length > 0 ? `${t.missingNote}:\n${notes.join('\n')}` : ''].filter(Boolean);
    item.tooltip = lines.length > 0 ? lines.join('\n\n') : t.menu;
    item.command = status === 'conflict' ? 'km.md.pull' : 'km.md.menu';
    item.show();
  }

  // ---- 中身 ----
  async function currentText(path) {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && relPath(d.uri.path) === path);
    if (doc) {
      return doc.getText();
    }
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uriOf(path)));
  }

  async function imageInfo(path, wantBytes = false) {
    const uri = uriOf(path);
    const stat = await vscode.workspace.fs.stat(uri);
    const cached = shaCache.get(path);
    if (!wantBytes && cached && cached.mtime === stat.mtime && cached.size === stat.size) {
      return { ...cached, bytes: null };
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    const info = { mtime: stat.mtime, size: bytes.byteLength, sha256: await sha256Hex(bytes) };
    shaCache.set(path, info);
    return { ...info, bytes };
  }

  /** 手元のハッシュ(md は整えた本文の sha256) */
  async function localHash(path, kind) {
    if (kind === 'md') {
      return sha256Hex(new TextEncoder().encode(normalizeText(await currentText(path))));
    }
    return (await imageInfo(path)).sha256;
  }

  /**
   * 1 つ送る。@returns 'sent'・'same'・'conflict'・'skipped'(大きすぎ・400)。だめなら投げる(status つき)
   * defer はまとめて送るとき(描き直しは最後に 1 回)。force はサーバーの今の中身を元にする(利用者が「上書き」を選んだとき)
   */
  async function sendOne(sp, b, path, { defer = false, force = false } = {}) {
    const remoteHash = sp.remote.get(b.rel) ?? '';
    const known = knownOf(sp).get(b.rel);
    if (b.kind === 'md') {
      const source = normalizeText(await currentText(path));
      if (new TextEncoder().encode(source).byteLength > MD_MAX_BYTES) {
        return { result: 'skipped', message: t.tooBig(path) };
      }
      const hash = await sha256Hex(new TextEncoder().encode(source));
      if (hash === remoteHash) {
        setKnown(sp, b.rel, hash);
        return { result: 'same' };
      }
      // 元にする印: 上書きを選んだならサーバーの今・覚えていればそれ(サーバーで変わっていれば 409)・知らなければ新しいファイルだけ送る
      const base = force ? remoteHash : known ?? (remoteHash === '' ? '' : null);
      if (base === null) {
        return { result: 'conflict', hash: remoteHash };
      }
      const saved = await post({ action: 'put_md', slug: sp.slug, path: b.rel, source, baseHash: base, defer: defer ? '1' : '0' });
      if (saved.status === 409) {
        return { result: 'conflict', hash: String(saved.body.hash ?? '') };
      }
      if (saved.status === 400) {
        return { result: 'skipped', message: String(saved.body.message ?? t.failedPrefix) };
      }
      if (saved.status !== 200) {
        throw failure(saved);
      }
      sp.remote.set(b.rel, String(saved.body.hash ?? hash));
      setKnown(sp, b.rel, String(saved.body.hash ?? hash));
      const notes = Array.isArray(saved.body.notes) ? saved.body.notes.filter((n) => typeof n === 'string').slice(0, 20) : [];
      notes.length > 0 ? sp.notes.set(b.rel, notes) : sp.notes.delete(b.rel);
      return { result: 'sent' };
    }
    const info = await imageInfo(path, true);
    if (info.size > IMAGE_MAX_BYTES) {
      return { result: 'skipped', message: t.tooBig(path) };
    }
    if (info.sha256 === remoteHash) {
      setKnown(sp, b.rel, info.sha256);
      return { result: 'same' };
    }
    // 画像の口は印を比べないので、ここで見る: サーバーにあって、覚えた印と違う(知らない)なら上書きせずに聞く
    if (!force && remoteHash !== '' && known !== remoteHash) {
      return { result: 'conflict', hash: remoteHash };
    }
    const ext = b.rel.slice(b.rel.lastIndexOf('.') + 1).toLowerCase();
    const sent = await post({ action: 'put_image', slug: sp.slug, path: b.rel, defer: defer ? '1' : '0' },
      { blob: new Blob([info.bytes], { type: IMAGE_TYPES[ext] }), name: b.rel.split('/').pop() });
    if (sent.status === 400) {
      return { result: 'skipped', message: String(sent.body.message ?? t.failedPrefix) };
    }
    if (sent.status !== 200) {
      throw failure(sent);
    }
    sp.remote.set(b.rel, String(sent.body.sha256 ?? info.sha256));
    setKnown(sp, b.rel, String(sent.body.sha256 ?? info.sha256));
    return { result: 'sent' };
  }

  function schedule(path, delay = null) {
    const st = stateOf(path);
    if (!st || st.status === 'conflict' || st.status === 'stopped') {
      return;
    }
    clearTimeout(st.timer);
    if (!st.inflight && st.status !== 'failed') {
      st.status = 'pending';
    }
    st.timer = setTimeout(() => send(path), delay ?? sendDelay(Date.now(), st.lastSentAt));
    render();
  }

  async function send(path) {
    const st = stateOf(path);
    if (!st || st.status === 'conflict' || st.status === 'stopped') {
      return;
    }
    if (st.inflight) {
      st.again = true;
      return;
    }
    st.inflight = true;
    st.again = false;
    clearTimeout(st.timer);
    try {
      const sp = await space(st.folder);
      st.status = 'sending';
      render();
      const out = await sendOne(sp, { rel: st.rel, kind: st.kind }, path);
      st.lastSentAt = Date.now();
      if (out.result === 'conflict') {
        st.status = 'conflict';
        st.message = t.conflict(st.slug, st.rel);
        render();
        askConflict(path, out.hash);
        return;
      }
      st.status = out.result === 'skipped' ? 'failed' : 'synced';
      st.message = out.message ?? '';
      st.failures = 0;
    } catch (error) {
      if (error?.status === 404 || error?.status === 403) {
        st.status = 'stopped';
        st.message = error.status === 403 ? t.notAdmin : String(error.message || t.failedPrefix);
        if (error.status === 403) {
          vscode.window.showErrorMessage(t.notAdmin);
        }
        return;
      }
      st.failures++;
      st.status = 'failed';
      st.message = `${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`;
      st.timer = setTimeout(() => send(path), retryDelay(st.failures));
    } finally {
      st.inflight = false;
      render();
      if (st.again && st.status !== 'conflict' && st.status !== 'stopped') {
        schedule(path);
      }
    }
  }

  async function writeLocal(path, kind, body) {
    if (kind === 'md') {
      const source = String(body.source ?? '');
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && relPath(d.uri.path) === path);
      if (doc) {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), source);
        await vscode.workspace.applyEdit(edit);
        await doc.save();
      } else {
        await vscode.workspace.fs.writeFile(uriOf(path), new TextEncoder().encode(source));
      }
      return;
    }
    const raw = atob(String(body.base64 ?? ''));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i);
    }
    shaCache.delete(path);
    await vscode.workspace.fs.writeFile(uriOf(path), bytes);
  }

  /** サーバーの 1 つを手元へ書く */
  async function pullOne(sp, folder, rel) {
    const got = await post({ action: 'file', slug: sp.slug, path: rel });
    if (got.status !== 200) {
      throw failure(got);
    }
    const kind = got.body.kind === 'image' ? 'image' : 'md';
    await writeLocal(folder + rel, kind, got.body);
    sp.remote.set(rel, String(kind === 'md' ? got.body.hash : got.body.sha256));
    setKnown(sp, rel, String(kind === 'md' ? got.body.hash : got.body.sha256));
    const st = states.get(folder + rel);
    if (st) {
      st.status = 'synced';
      st.message = '';
    }
  }

  async function askConflict(path) {
    const st = stateOf(path);
    const pick = await vscode.window.showWarningMessage(t.conflict(st.slug, st.rel), t.keepMine, t.takeTheirs);
    const sp = await space(st.folder, true).catch(() => null);
    if (!sp) {
      return;
    }
    if (pick === t.keepMine) {
      // サーバーのいまの中身を元にして送り直す
      setKnown(sp, st.rel, sp.remote.get(st.rel) ?? null);
      st.status = 'pending';
      st.message = '';
      schedule(path, 0);
    } else if (pick === t.takeTheirs) {
      try {
        st.inflight = true;
        await pullOne(sp, st.folder, st.rel);
      } catch (error) {
        st.status = 'failed';
        st.message = `${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`;
      } finally {
        st.inflight = false;
        render();
      }
    }
  }

  /** 手元のフォルダの一覧と、そのハッシュ(相対 → sha256) */
  async function localMap(folder) {
    const files = folderFiles(bindings, folder, paths());
    const hashes = new Map();
    for (const [rel, path] of files) {
      try {
        hashes.set(rel, await localHash(path, wsKind(rel)));
      } catch {
        // 読めないものは送らない
      }
    }
    return { files, hashes };
  }

  /** 比べて同じだったものの印を覚える(このあと、ほかの所で変わったら気づける) */
  function rememberSame(sp, hashes) {
    for (const [rel, sha] of hashes) {
      if (sp.remote.get(rel) === sha) {
        setKnown(sp, rel, sha);
      }
    }
  }

  /** まとめて送る(描き直しは最後に 1 回)。remove はサーバーで消すもの。利用者が選んだ操作なので、サーバーの今の中身を元にする(force) */
  async function bulkPush(folder, sp, rels, remove = []) {
    const slug = sp.slug;
    let sent = 0;
    const problems = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t.sendingMany(slug), cancellable: false }, async (progress) => {
      const list = uploadOrder(rels);
      const total = list.length + remove.length;
      let i = 0;
      for (const rel of list) {
        await new Promise((resolve) => setTimeout(resolve, bulkPause(i)));
        progress.report({ message: rel, increment: 100 / Math.max(1, total) });
        const out = await sendOne(sp, { rel, kind: wsKind(rel) }, folder + rel, { defer: true, force: true });
        if (out.result === 'sent') {
          sent++;
        } else if (out.result === 'skipped' || out.result === 'conflict') {
          problems.push(out.message ?? rel);
        }
        i++;
      }
      for (const rel of remove) {
        await new Promise((resolve) => setTimeout(resolve, bulkPause(i)));
        progress.report({ message: rel, increment: 100 / Math.max(1, total) });
        const got = await post({ action: 'delete_file', slug, path: rel, defer: '1' });
        if (got.status !== 200) {
          throw failure(got);
        }
        sp.remote.delete(rel);
        setKnown(sp, rel, null);
        i++;
      }
      const rendered = await post({ action: 'render', slug });
      if (rendered.status === 200) {
        applyManifest(sp, rendered.body);
      }
    });
    vscode.window.showInformationMessage(t.doneMany(sent + remove.length) + (problems.length > 0 ? `\n${problems.slice(0, 5).join('\n')}` : ''));
    render();
  }

  async function bulkPull(folder, sp, rels) {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t.pullingMany(sp.slug), cancellable: false }, async (progress) => {
      let i = 0;
      for (const rel of rels) {
        await new Promise((resolve) => setTimeout(resolve, bulkPause(i)));
        progress.report({ message: rel, increment: 100 / Math.max(1, rels.length) });
        await pullOne(sp, folder, rel);
        i++;
      }
    });
    vscode.window.showInformationMessage(t.pulledMany(rels.length));
    render();
  }

  // ---- コマンド ----
  async function refreshArticles() {
    const got = await post({ action: 'state' });
    if (got.status === 200 && got.body.canPublish === true && Array.isArray(got.body.articles)) {
      articles = got.body.articles;
    }
    return articles;
  }

  /** 結び付けるフォルダ: エクスプローラーで選んだフォルダ、か、開いているファイルのフォルダとその上 */
  async function chooseFolder(uri) {
    if (uri && uri.scheme === 'file') {
      const rel = relPath(uri.path);
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type & vscode.FileType.Directory) {
          return cleanFolder(rel);
        }
      } catch {
        // 下で決める
      }
      return pickAncestor(rel);
    }
    const path = activePath();
    if (!path) {
      vscode.window.showWarningMessage(t.notInFolder);
      return null;
    }
    return pickAncestor(path);
  }

  async function pickAncestor(path) {
    const parts = String(path).split('/').slice(0, -1);
    const options = [];
    for (let i = parts.length; i >= 0; i--) {
      const folder = cleanFolder(parts.slice(0, i).join('/'));
      if (folder !== null) {
        options.push({ id: folder, label: folder === '' ? t.root : folder });
      }
    }
    if (options.length === 1) {
      return options[0].id;
    }
    const pick = await vscode.window.showQuickPick(options, { placeHolder: t.pickFolder });
    return pick ? pick.id : null;
  }

  async function createSpace(folder) {
    const slug = await vscode.window.showInputBox({
      prompt: t.slugPrompt,
      value: slugFromName(folder === '' ? 'notes' : folder),
      validateInput: (v) => (SLUG_PATTERN.test(v) ? (articles.some((a) => a.slug === v) ? t.slugUsed : null) : t.slugBad),
    });
    if (!slug) {
      return null;
    }
    let heading = '';
    const files = folderFiles(bindings.has(folder) ? bindings : new Map([...bindings, [folder, { slug }]]), folder, paths());
    for (const name of ['README.md', 'readme.md', 'index.md']) {
      if (files.has(name)) {
        heading = firstHeading(await currentText(files.get(name)).catch(() => ''));
        break;
      }
    }
    const title = await vscode.window.showInputBox({ prompt: t.titlePrompt, value: heading });
    if (title === undefined) {
      return null;
    }
    const vis = await vscode.window.showQuickPick([{ id: 'signed_in', label: t.signedIn }, { id: 'public', label: t.everyone }], { placeHolder: t.pickVisibility });
    if (!vis) {
      return null;
    }
    const made = await post({ action: 'create', slug, title, visibility: vis.id });
    if (made.status !== 200) {
      vscode.window.showErrorMessage(`${t.failedPrefix}: ${made.body.message ?? made.status}`);
      return null;
    }
    await refreshArticles();
    return slug;
  }

  async function bind(uri) {
    const folder = await chooseFolder(uri);
    if (folder === null) {
      return;
    }
    await refreshArticles();
    const pick = await vscode.window.showQuickPick([
      { id: '#new', label: t.newArticle },
      ...articles.map((a) => ({
        id: a.slug,
        label: a.title || a.slug,
        description: [a.slug, a.visibility === 'public' ? t.everyone : t.signedIn, `${a.pages ?? 0} pages`, a.hasEn ? 'English' : ''].filter(Boolean).join(' · '),
      })),
    ], { placeHolder: t.pickArticle, matchOnDescription: true });
    if (!pick) {
      return;
    }
    const created = pick.id === '#new';
    const slug = created ? await createSpace(folder) : pick.id;
    if (!slug) {
      return;
    }
    const other = boundElsewhere(bindings, folder, slug);
    if (other !== null) {
      bindings.delete(other);
      vscode.window.showInformationMessage(t.takenOver(other));
    }
    bindings.set(folder, { slug });
    spaces.delete(folder);
    for (const [p, st] of [...states]) {
      if (st.folder === folder || st.folder === other) {
        clearTimeout(st.timer);
        states.delete(p);
      }
    }
    await saveBindings();
    vscode.window.showInformationMessage(t.bound(slug));

    try {
      const sp = await space(folder, true);
      const { hashes } = await localMap(folder);
      const plan = planSync(hashes, sp.remote);
      rememberSame(sp, hashes);
      if (plan.upload.length === 0 && plan.download.length === 0) {
        render();
        return;
      }
      if (created || sp.remote.size === 0) {
        await bulkPush(folder, sp, plan.upload);
        return;
      }
      const mine = t.useMine(plan.remoteOnly.length);
      const answer = await vscode.window.showWarningMessage(t.differs(slug, plan), { modal: true }, mine, t.useTheirs);
      if (answer === mine) {
        await bulkPush(folder, sp, plan.upload, plan.remoteOnly);
      } else if (answer === t.useTheirs) {
        await bulkPull(folder, sp, plan.download);
      }
    } catch (error) {
      vscode.window.showErrorMessage(`${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`);
    }
    render();
  }

  /** 開いているファイルの結び付け(無ければ知らせる) */
  function activeBinding() {
    const path = activePath();
    const b = path ? bindingFor(bindings, path) : null;
    if (!b) {
      vscode.window.showWarningMessage(path ? t.notBound : t.notInFolder);
    }
    return b ? { ...b, path } : null;
  }

  vscode.commands.registerCommand('km.md.bind', bind);
  vscode.commands.registerCommand('km.md.open', async () => {
    const path = activePath();
    const b = path ? bindingFor(bindings, path) : null;
    if (!b) {
      if (isMd(path)) {
        bind();
      }
      return;
    }
    if (!htmlOrigin) {
      return;
    }
    const sp = await space(b.folder).catch(() => null);
    window.open(pageUrl(htmlOrigin, b.slug, b.kind === 'md' ? b.rel : '', sp?.entry ?? null), '_blank', 'noopener');
  });
  vscode.commands.registerCommand('km.md.pull', async () => {
    const b = activeBinding();
    if (!b) {
      return;
    }
    try {
      const sp = await space(b.folder, true);
      const { hashes } = await localMap(b.folder);
      const plan = planSync(hashes, sp.remote);
      rememberSame(sp, hashes);
      if (plan.download.length === 0) {
        vscode.window.showInformationMessage(t.nothing);
        return;
      }
      const changed = plan.download.length - plan.remoteOnly.length;
      if (changed > 0) {
        const answer = await vscode.window.showWarningMessage(t.pullAsk(changed), { modal: true }, t.pullYes);
        if (answer !== t.pullYes) {
          return;
        }
      }
      await bulkPull(b.folder, sp, plan.download);
      for (const rel of plan.download) {
        const st = states.get(b.folder + rel);
        if (st) {
          st.status = 'synced';
          st.message = '';
        }
      }
    } catch (error) {
      vscode.window.showErrorMessage(`${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`);
    }
    render();
  });
  vscode.commands.registerCommand('km.md.push', async () => {
    const b = activeBinding();
    if (!b) {
      return;
    }
    try {
      const sp = await space(b.folder, true);
      const { hashes } = await localMap(b.folder);
      const plan = planSync(hashes, sp.remote);
      rememberSame(sp, hashes);
      if (plan.upload.length === 0) {
        vscode.window.showInformationMessage(t.nothing);
        return;
      }
      await bulkPush(b.folder, sp, plan.upload);
      for (const rel of plan.upload) {
        const st = states.get(b.folder + rel);
        if (st) {
          st.status = 'synced';
          st.message = '';
        }
      }
    } catch (error) {
      vscode.window.showErrorMessage(`${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`);
    }
    render();
  });
  vscode.commands.registerCommand('km.md.entry', async () => {
    const b = activeBinding();
    if (!b) {
      return;
    }
    try {
      const sp = await space(b.folder, true);
      const pages = [...sp.remote.keys()].filter((rel) => wsKind(rel) === 'md' && !rel.startsWith('en/')).sort();
      const auto = sp.chosenEntry === '' ? sp.entry : null;
      const pick = await vscode.window.showQuickPick([
        { id: '', label: t.entryAuto(auto), picked: sp.chosenEntry === '' },
        ...pages.map((rel) => ({ id: rel, label: rel, description: rel === sp.entry ? '✓' : '' })),
      ], { placeHolder: t.entry });
      if (!pick) {
        return;
      }
      const got = await post({ action: 'set_entry', slug: sp.slug, entry: pick.id });
      if (got.status !== 200) {
        throw failure(got);
      }
      applyManifest(sp, got.body);
      vscode.window.showInformationMessage(t.entrySaved(pick.id));
    } catch (error) {
      vscode.window.showErrorMessage(`${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`);
    }
  });
  vscode.commands.registerCommand('km.md.unbind', async () => {
    const b = activeBinding();
    if (!b) {
      return;
    }
    bindings.delete(b.folder);
    spaces.delete(b.folder);
    for (const [p, st] of [...states]) {
      if (st.folder === b.folder) {
        clearTimeout(st.timer);
        states.delete(p);
      }
    }
    await saveBindings();
    render();
    vscode.window.showInformationMessage(t.unbound);
  });
  vscode.commands.registerCommand('km.md.menu', async () => {
    const path = activePath();
    if (!path || !bindingFor(bindings, path)) {
      await bind();
      return;
    }
    const pick = await vscode.window.showQuickPick([
      { id: 'km.md.open', label: `$(globe) ${t.open}` },
      { id: 'km.md.push', label: `$(cloud-upload) ${t.push}` },
      { id: 'km.md.pull', label: `$(cloud-download) ${t.pull}` },
      { id: 'km.md.entry', label: `$(home) ${t.entry}` },
      { id: 'km.md.bind', label: `$(link) ${t.bind}` },
      { id: 'km.md.unbind', label: `$(debug-disconnect) ${t.unbind}` },
    ], { placeHolder: t.menu });
    if (pick) {
      vscode.commands.executeCommand(pick.id);
    }
  });

  // ---- 書いたら送る ----
  vscode.workspace.onDidChangeTextDocument((event) => {
    const uri = event.document.uri;
    if (uri.scheme !== 'file' || event.contentChanges.length === 0) {
      return;
    }
    const path = relPath(uri.path);
    const b = bindingFor(bindings, path);
    if (b && b.kind === 'md') {
      schedule(path);
    }
  });
  // 画像を置いた・差し替えた・新しい md を作った・開いていない md が変わった(ほかの窓や同期から): そのファイルを送る(同じ中身なら送らない)
  const onTouched = (uri) => {
    if (uri.scheme !== 'file') {
      return;
    }
    const path = relPath(uri.path);
    shaCache.delete(path);
    const b = bindingFor(bindings, path);
    if (b) {
      schedule(path);
    }
  };
  try {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{md,markdown,MD,png,jpg,jpeg,gif,webp,PNG,JPG,JPEG,GIF,WEBP}');
    watcher.onDidCreate(onTouched);
    watcher.onDidChange(onTouched);
  } catch {
    // 見張れなければ、「いまワークスペースへ送る」で上がる
  }
  vscode.workspace.onDidCreateFiles((event) => {
    for (const uri of event.files) {
      onTouched(uri);
    }
  });

  /** サーバーでも消すかを聞いて消す。gone は folder → 相対パスの一覧 */
  async function removeRemote(gone) {
    for (const [folder, rels] of gone) {
      const sp = spaces.get(folder);
      if (!sp || rels.length === 0) {
        continue;
      }
      const answer = await vscode.window.showWarningMessage(t.deleteAsk(sp.slug, rels), t.deleteYes, t.deleteNo);
      if (answer !== t.deleteYes) {
        continue;
      }
      try {
        for (const [i, rel] of rels.entries()) {
          await new Promise((resolve) => setTimeout(resolve, bulkPause(i)));
          const got = await post({ action: 'delete_file', slug: sp.slug, path: rel, defer: rels.length > 1 ? '1' : '0' });
          if (got.status !== 200) {
            throw failure(got);
          }
          sp.remote.delete(rel);
          sp.notes.delete(rel);
          setKnown(sp, rel, null);
        }
        if (rels.length > 1) {
          const rendered = await post({ action: 'render', slug: sp.slug });
          if (rendered.status === 200) {
            applyManifest(sp, rendered.body);
          }
        }
      } catch (error) {
        vscode.window.showErrorMessage(`${t.failedPrefix}${error?.message ? `: ${error.message}` : ''}`);
      }
    }
  }

  // ファイル・フォルダを消した: サーバーでも消すか聞く(結び付けのフォルダごと消したときは、サーバーは残す)
  vscode.workspace.onDidDeleteFiles(async (event) => {
    const gone = new Map();
    for (const uri of event.files) {
      if (uri.scheme !== 'file') {
        continue;
      }
      const path = relPath(uri.path);
      for (const [p, st] of [...states]) {
        if (p === path || p.startsWith(`${path}/`)) {
          clearTimeout(st.timer);
          states.delete(p);
        }
      }
      const a = containing(bindings, path);
      const sp = a ? await space(a.folder).catch(() => null) : null;
      const rels = sp ? removedRels(bindings, path, sp.remote.keys()) : [];
      if (rels.length > 0) {
        gone.set(a.folder, [...(gone.get(a.folder) ?? []), ...rels]);
      }
    }
    await removeRemote(gone);
    render();
  });  // 名前を変えた・動かした: 同じワークスペースの中ならサーバーでも名前を変える。外へ出たら消すか聞く。入ってきたものは送る
  vscode.workspace.onDidRenameFiles(async (event) => {
    const gone = new Map();
    for (const { oldUri, newUri } of event.files) {
      if (oldUri.scheme !== 'file' || newUri.scheme !== 'file') {
        continue;
      }
      const from = relPath(oldUri.path);
      const to = relPath(newUri.path);
      const a = containing(bindings, from);
      const sp = a ? await space(a.folder).catch(() => null) : null;
      if (sp) {
        const folder = a.folder;
        const { pairs, gone: rels } = renamePairs(bindings, from, to, sp.remote.keys());
        for (const [a, b] of pairs) {
          const got = await post({ action: 'rename_file', slug: sp.slug, from: a, to: b });
          if (got.status === 200) {
            const sha = sp.remote.get(a);
            const was = knownOf(sp).get(a);
            sp.remote.delete(a);
            sp.remote.set(String(got.body.path ?? b), sha);
            setKnown(sp, a, null);
            if (was !== undefined) {
              setKnown(sp, String(got.body.path ?? b), was);
            }
          } else {
            vscode.window.showErrorMessage(`${t.failedPrefix}: ${got.body.message ?? got.status}`);
          }
        }
        if (rels.length > 0) {
          gone.set(folder, [...(gone.get(folder) ?? []), ...rels]);
        }
      }
      for (const [p, st] of [...states]) {
        if (p === from || p.startsWith(`${from}/`)) {
          clearTimeout(st.timer);
          states.delete(p);
        }
      }
      // 動かした先の中身(別のワークスペースへ入った・名前を変えて使えるようになった)を送る(同じ中身なら何もしない)
      for (const p of paths()) {
        if ((p === to || p.startsWith(`${to}/`)) && bindingFor(bindings, p)) {
          schedule(p);
        }
      }
    }
    await removeRemote(gone);
    render();
  });
  // km-articles.json がほかの端末から届いた・手で直した
  vscode.workspace.onDidSaveTextDocument((doc) => {
    if (doc.uri.scheme === 'file' && relPath(doc.uri.path) === BINDINGS_FILE) {
      loadBindings();
    }
  });
  vscode.window.onDidChangeActiveTextEditor(() => {
    loadBindings();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      // 隠す前に、書きかけを待たずに送る
      for (const [path, st] of states) {
        if (st.status === 'pending') {
          send(path);
        }
      }
    }
  });

  await loadBindings();
  return { bindings: () => bindings, states, spaces };
}
