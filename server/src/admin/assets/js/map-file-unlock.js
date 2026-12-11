/*
 * パスワード付きの地図のファイルを、**ブラウザの中だけで**開いてから上げる(2026-11-23、段 7-4。
 * 利用者「アプリの地図を取り込むで、パスワードを付けたのが取り込めない」)。
 *
 * 包みはアプリの BackupCrypto.kt(Test)と同じ形:
 *   {"format":"kosenmap-encrypted","formatVersion":1,"inner":"kosenmap-map","kdf":"PBKDF2WithHmacSHA256",
 *    "iterations":210000,"salt":"…(16 バイト)","iv":"…(12 バイト)","compression":"gzip","data":"…"}
 *   鍵 = PBKDF2-HMAC-SHA256(パスワードの UTF-8, salt, iterations, 256 ビット)
 *   data = AES-GCM(タグ 128 ビット・追加データ "kosenmap-encrypted:1:<inner>")で閉じた gzip
 *
 * - **パスワードはサーバーへ送らない。** 欄に name を付けない(フォームで送られない)。
 *   開いた中身を同じファイルの欄に入れ直し、ふだんの「上げる」でその中身だけを送る
 * - 2026-11-23(段 7-7)から逆向きの encrypt も持つ: Website からの書き出し(form[data-km-map-export])にパスワードを付けるとき、
 *   同じオリジンの GET で書き出しを受け取り(fetch はここだけ。パスワードは載せない)、ここで包んでから落とす
 * - 付ける欄: `<input type="file" data-km-unlock>`(admin/map-sync.php の地図・イベント、admin/map-publish.php の配信)
 * - 開けないまま送ろうとしたら止める。JS が動かずに包みのまま届いたら、サーバーが断りの文を返す
 *   (lib/app-map.php の km_app_map_locked_upload_message)
 * - 回数は 10,000〜2,000,000 だけ受ける(アプリと同じ幅)。解いた大きさは data-km-unlock-max(バイト。既定 20MB)まで
 *
 * node では DOM に触らず、純粋な部分(isLocked・decrypt)だけを返す(src/scripts/js/map-file-unlock.test.js)
 */
(function (root) {
  'use strict';

  const FORMAT = 'kosenmap-encrypted';
  const FORMAT_VERSION = 1;
  const KDF = 'PBKDF2WithHmacSHA256';
  const MIN_ITERATIONS = 10000;
  const MAX_ITERATIONS = 2000000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;
  const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
  /** アプリの ENCRYPTED_HEAD と同じ(頭の format → formatVersion の並びで見分ける) */
  const HEAD = /^\s*\{\s*"format"\s*:\s*"kosenmap-encrypted"\s*,\s*"formatVersion"\s*:\s*1\b/;

  /** 開けなかった理由。code: shape(形が違う)・kdf・compression・wrong-password・too-large・unsupported */
  class UnlockError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  /** パスワード付きの包みか(頭の 200 文字だけ見る) */
  function isLocked(text) {
    return HEAD.test(String(text).slice(0, 200));
  }

  function base64Bytes(value, expectedLength) {
    if (typeof value !== 'string' || value === '') throw new UnlockError('shape', 'パスワード付きのファイルの形が違います。');
    let binary;
    try {
      binary = atob(value);
    } catch (_) {
      throw new UnlockError('shape', 'パスワード付きのファイルの形が違います。');
    }
    if (expectedLength !== undefined && binary.length !== expectedLength) {
      throw new UnlockError('shape', 'パスワード付きのファイルの形が違います。');
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /** 包みの項目を読む(パスワードは要らない)。形が違えば UnlockError */
  function parseEnvelope(text) {
    if (!isLocked(text)) throw new UnlockError('shape', 'パスワード付きのファイルではありません。');
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (_) {
      doc = null;
    }
    if (!doc || typeof doc !== 'object' || doc.format !== FORMAT || doc.formatVersion !== FORMAT_VERSION) {
      throw new UnlockError('shape', 'パスワード付きのファイルとして読めません。');
    }
    if (doc.kdf !== KDF) throw new UnlockError('kdf', '知らない鍵の作り方です。新しい管理画面で開いてください。');
    if (doc.compression !== 'gzip') throw new UnlockError('compression', '知らない縮め方です。');
    const iterations = Number(doc.iterations);
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      throw new UnlockError('shape', 'パスワード付きのファイルの形が違います。');
    }
    if (typeof doc.inner !== 'string') throw new UnlockError('shape', 'パスワード付きのファイルの形が違います。');
    return {
      inner: doc.inner,
      iterations,
      salt: base64Bytes(doc.salt, SALT_BYTES),
      iv: base64Bytes(doc.iv, IV_BYTES),
      data: base64Bytes(doc.data),
    };
  }

  /** gzip を戻す。**上限を超えたら止める**(小さな包みが巨大に膨らまないように) */
  async function gunzip(bytes, maxBytes, Decompression) {
    if (typeof Decompression !== 'function') {
      throw new UnlockError('unsupported', 'このブラウザでは開けません(DecompressionStream がありません)。新しい Chrome・Edge・Safari で開いてください。');
    }
    const reader = new Blob([bytes]).stream().pipeThrough(new Decompression('gzip')).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      let step;
      try {
        step = await reader.read();
      } catch (_) {
        throw new UnlockError('shape', '中身を戻せませんでした(ファイルが壊れています)。');
      }
      if (step.done) break;
      total += step.value.length;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) { /* 止めるだけ */ }
        throw new UnlockError('too-large', '開いた中身が大きすぎます(' + Math.round(maxBytes / 1024 / 1024) + 'MB まで)。');
      }
      chunks.push(step.value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  /**
   * 開く。戻りは中身(書き出しの JSON のバイト列)。
   * options: subtle(既定は crypto.subtle)・DecompressionStream・maxBytes
   */
  async function decrypt(text, password, options) {
    const opts = options || {};
    const subtle = opts.subtle || (root.crypto && root.crypto.subtle);
    if (!subtle) {
      throw new UnlockError('unsupported', 'このブラウザでは開けません(暗号の機能がありません。https で開いてください)。');
    }
    const envelope = parseEnvelope(text);
    const encoder = new TextEncoder();
    const baseKey = await subtle.importKey('raw', encoder.encode(String(password)), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey(
      { name: 'PBKDF2', salt: envelope.salt, iterations: envelope.iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    let compressed;
    try {
      compressed = new Uint8Array(await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: envelope.iv,
          additionalData: encoder.encode(FORMAT + ':' + FORMAT_VERSION + ':' + envelope.inner),
          tagLength: 128,
        },
        key,
        envelope.data
      ));
    } catch (_) {
      // AES-GCM はパスワード違いも壊れたファイルも同じ形で失敗する(アプリと同じく見分けない)
      throw new UnlockError('wrong-password', 'パスワードが違うか、ファイルが壊れています。');
    }
    return gunzip(compressed, opts.maxBytes || DEFAULT_MAX_BYTES, opts.DecompressionStream || root.DecompressionStream);
  }

  /** アプリの BACKUP_PBKDF2_ITERATIONS・BACKUP_PASSWORD_MIN_LENGTH と同じ */
  const SEAL_ITERATIONS = 210000;
  const PASSWORD_MIN_LENGTH = 6;

  function bytesBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  async function gzip(bytes, Compression) {
    if (typeof Compression !== 'function') {
      throw new UnlockError('unsupported', 'このブラウザではパスワードを付けられません(CompressionStream がありません)。新しい Chrome・Edge・Safari で開いてください。');
    }
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new Compression('gzip'))).arrayBuffer());
  }

  /**
   * 包む(2026-11-23、段 7-7。Website からの書き出しにパスワードを付ける)。アプリの encryptBackup と同じ形・同じ項目の並び
   * (format → formatVersion が頭。アプリとサーバーが頭の並びで見分ける)。戻りは包みの JSON の文字列。
   * options: inner(既定 kosenmap-map)・iterations・subtle・CompressionStream・getRandomValues
   */
  async function encrypt(plain, password, options) {
    const opts = options || {};
    const subtle = opts.subtle || (root.crypto && root.crypto.subtle);
    if (!subtle) {
      throw new UnlockError('unsupported', 'このブラウザではパスワードを付けられません(暗号の機能がありません。https で開いてください)。');
    }
    const text = String(password);
    if (text.length < PASSWORD_MIN_LENGTH) {
      throw new UnlockError('short', 'パスワードは ' + PASSWORD_MIN_LENGTH + ' 文字以上にしてください。');
    }
    const inner = opts.inner || 'kosenmap-map';
    const iterations = opts.iterations || SEAL_ITERATIONS;
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      throw new UnlockError('shape', '回数が範囲の外です。');
    }
    const random = opts.getRandomValues || ((array) => root.crypto.getRandomValues(array));
    const salt = random(new Uint8Array(SALT_BYTES));
    const iv = random(new Uint8Array(IV_BYTES));
    const encoder = new TextEncoder();
    const baseKey = await subtle.importKey('raw', encoder.encode(text), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const compressed = await gzip(plain instanceof Uint8Array ? plain : encoder.encode(String(plain)), opts.CompressionStream || root.CompressionStream);
    const sealed = new Uint8Array(await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(FORMAT + ':' + FORMAT_VERSION + ':' + inner), tagLength: 128 },
      key,
      compressed
    ));
    // 並びが意味を持つ(JSON.stringify は入れた順に書く)
    return JSON.stringify({
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      inner,
      kdf: KDF,
      iterations,
      salt: bytesBase64(salt),
      iv: bytesBase64(iv),
      compression: 'gzip',
      data: bytesBase64(sealed),
    });
  }

  const api = { isLocked, parseEnvelope, decrypt, encrypt, UnlockError, MIN_ITERATIONS, MAX_ITERATIONS, SEAL_ITERATIONS, PASSWORD_MIN_LENGTH };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    return;
  }
  root.KmMapFileUnlock = api;
  if (typeof document === 'undefined') return;

  // ---------------------------------------------------------------- 画面(ここから下はブラウザだけ)

  /** 辞書に無ければ日本語の原文(KmI18n.t は無いキーをそのまま返す) */
  const tr = (key, ja) => {
    const value = root.KmI18n ? root.KmI18n.t(key) : null;
    return value && value !== key ? value : ja;
  };

  const el = (tag, className, key, ja) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (key) {
      node.dataset.i18n = key;
      node.textContent = tr(key, ja);
    }
    return node;
  };

  function attach(input) {
    if (input.dataset.kmUnlockReady === '1') return;
    input.dataset.kmUnlockReady = '1';
    const maxBytes = Number(input.dataset.kmUnlockMax) || DEFAULT_MAX_BYTES;

    const box = el('div', 'km-unlock border rounded p-2 mt-2 d-none');
    const note = el('div', 'form-text mt-0 mb-1', 'mapUnlock.note',
      'パスワード付きのファイルです。アプリで付けたパスワードを入れて「開く」を押してください(パスワードはこの端末の外へ送りません)。');
    const row = el('div', 'input-group input-group-sm');
    const password = document.createElement('input');
    // **name を付けない**(フォームで送られない)
    password.type = 'password';
    password.className = 'form-control';
    password.autocomplete = 'off';
    password.setAttribute('aria-label', tr('mapUnlock.password', 'パスワード'));
    const button = el('button', 'btn btn-outline-primary', 'mapUnlock.open', '開く');
    button.type = 'button';
    row.append(password, button);
    const status = el('div', 'small mt-1');
    status.setAttribute('role', 'status');
    box.append(note, row, status);
    input.insertAdjacentElement('afterend', box);

    let lockedFile = null;
    const say = (text, tone) => {
      status.textContent = text;
      status.className = 'small mt-1 ' + (tone === 'error' ? 'text-danger' : tone === 'ok' ? 'text-success' : 'text-body-secondary');
    };
    const lock = (file) => {
      lockedFile = file;
      input.dataset.kmLocked = '1';
      box.classList.remove('d-none');
      say('', '');
      password.value = '';
      password.focus();
    };
    const clear = () => {
      lockedFile = null;
      delete input.dataset.kmLocked;
      box.classList.add('d-none');
      password.value = '';
      say('', '');
    };

    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) {
        clear();
        return;
      }
      let head = '';
      try {
        head = await file.slice(0, 512).text();
      } catch (_) {
        head = '';
      }
      if (isLocked(head)) lock(file); else clear();
    });

    const unlock = async () => {
      if (!lockedFile) return;
      if (password.value === '') {
        say(tr('mapUnlock.needPassword', 'パスワードを入れてください。'), 'error');
        password.focus();
        return;
      }
      button.disabled = true;
      say(tr('mapUnlock.working', '開いています…'), '');
      try {
        if (lockedFile.size > maxBytes * 2) {
          throw new UnlockError('too-large', tr('mapUnlock.tooLarge', 'ファイルが大きすぎます。'));
        }
        const plain = await decrypt(await lockedFile.text(), password.value, { maxBytes });
        const name = lockedFile.name.replace(/(\.json)?$/i, '.json');
        const opened = new File([plain], name, { type: 'application/json' });
        const transfer = new DataTransfer();
        transfer.items.add(opened);
        input.files = transfer.files; // change は起きない(lock がやり直されない)
        lockedFile = null;
        delete input.dataset.kmLocked;
        password.value = '';
        say(tr('mapUnlock.opened', '開きました。このまま上げてください(送るのは開いた中身だけです)。'), 'ok');
      } catch (error) {
        const message = error && error.code === 'wrong-password'
          ? tr('mapUnlock.wrongPassword', 'パスワードが違うか、ファイルが壊れています。')
          : (error && error.message) || tr('mapUnlock.failed', '開けませんでした。');
        say(message, 'error');
        password.select();
      } finally {
        button.disabled = false;
      }
    };

    button.addEventListener('click', unlock);
    // パスワードの欄で Enter を押してもフォームを送らない(開くだけ)
    password.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        unlock();
      }
    });
  }

  // 開かないまま送ろうとしたら止める(確認の窓より先に。window の捕捉で受ける)
  root.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const pending = form.querySelector('input[type="file"][data-km-unlock][data-km-locked="1"]');
    if (!pending) return;
    event.preventDefault();
    event.stopPropagation();
    const box = pending.nextElementSibling;
    const status = box && box.querySelector('[role="status"]');
    if (status) {
      status.textContent = tr('mapUnlock.notYet', '先にパスワードを入れて「開く」を押してください。');
      status.className = 'small mt-1 text-danger';
    }
    const field = box && box.querySelector('input[type="password"]');
    if (field) field.focus();
  }, true);

  /**
   * Website の地図を書き出す欄(admin/map-sync.php の form[data-km-map-export]。段 7-7)。
   * パスワードが空なら、ふつうに送る(ブラウザがそのまま落とす)。入っていれば止めて、同じ口を受け取り、ここで包んでから落とす。
   * **パスワードの欄に name は無い**ので、FormData にも URL にも乗らない(サーバーへ送らない)
   */
  function attachExport(form) {
    const password = form.querySelector('[data-km-export-password]');
    const confirmation = form.querySelector('[data-km-export-confirm]');
    const status = form.querySelector('[data-km-export-status]');
    const button = form.querySelector('button[type="submit"]');
    if (!password || !confirmation) return;
    const say = (text, tone) => {
      if (!status) return;
      status.textContent = text;
      status.className = 'small mt-1 ' + (tone === 'error' ? 'text-danger' : tone === 'ok' ? 'text-success' : 'text-body-secondary');
    };
    form.addEventListener('submit', async (event) => {
      if (password.value === '' && confirmation.value === '') {
        say('', '');
        return; // パスワードなし: ふつうのダウンロード
      }
      event.preventDefault();
      if (password.value.length < PASSWORD_MIN_LENGTH) {
        say(tr('mapUnlock.exportShort', 'パスワードは 6 文字以上にしてください。'), 'error');
        password.focus();
        return;
      }
      if (password.value !== confirmation.value) {
        say(tr('mapUnlock.exportMismatch', '確認のパスワードが合いません。'), 'error');
        confirmation.focus();
        return;
      }
      if (button) button.disabled = true;
      say(tr('mapUnlock.exportWorking', '書き出してパスワードを付けています…'), '');
      try {
        const url = new URL(form.action, root.location.href);
        url.search = new URLSearchParams(new FormData(form)).toString();
        const response = await fetch(url.toString(), { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok || !(response.headers.get('Content-Type') || '').includes('application/json')) {
          throw new UnlockError('export', tr('mapUnlock.exportFailed', '書き出せませんでした。') + '(' + response.status + ')');
        }
        const disposition = response.headers.get('Content-Disposition') || '';
        const match = /filename="([^"]+)"/.exec(disposition);
        const name = (match ? match[1] : 'kosenmap-map-web.json').replace(/\.json$/i, '') + '-locked.json';
        const sealed = await encrypt(new Uint8Array(await response.arrayBuffer()), password.value, { inner: 'kosenmap-map' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([sealed], { type: 'application/json' }));
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        password.value = '';
        confirmation.value = '';
        say(tr('mapUnlock.exportDone', 'パスワード付きで書き出しました。') + '(' + name + ')', 'ok');
      } catch (error) {
        say((error && error.message) || tr('mapUnlock.exportFailed', '書き出せませんでした。'), 'error');
      } finally {
        if (button) button.disabled = false;
      }
    });
  }

  const boot = () => {
    document.querySelectorAll('input[type="file"][data-km-unlock]').forEach(attach);
    document.querySelectorAll('form[data-km-map-export]').forEach(attachExport);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
