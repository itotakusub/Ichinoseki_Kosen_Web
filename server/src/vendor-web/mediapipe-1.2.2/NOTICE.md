# MediaPipe 1.2.2(段 20-C「カメラの景色で今いる場所」)

公開の `/camera.php` と管理画面の `admin/panorama-embed.php` だけが読む。**地図本体(`/`)は読まない。**

| ファイル | 取得元 | sha256 |
|---|---|---|
| `vision_bundle.mjs` | npm `@mediapipe/tasks-vision@1.2.2`(Apache-2.0。tgz の sha512 は npm の dist.integrity と一致を確認) | `b65acb59b370cd6561afd9d04c29ed7a87e7ed6386922ac1b263af1f1ad06b7d` |
| `wasm/vision_wasm_internal.js` | 同上 | `f2b9c17131ea79716ec6bf07b117a087b2749a6f8a1e2f1f2e77a9382092db5b` |
| `wasm/vision_wasm_internal.wasm` | 同上 | `f5bd25147ac89d506074293ce2675969b10e827180db95a0d9689c2ed80764ab` |
| `mobilenet_v3_small.tflite` | `https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite`(版 1 で固定) | `bbbb4c51a55a53905af1daec995ca1aae355046f8839bb8c9f5ce9271394bc40` |

- 取得: 2026-11-24。1.2.3 は公開から 2 週間たっていなかったので 1.2.2(2026-11-03 公開)にした。
- **中身は書き換えていない**(ハッシュが公式と一致するように)。
- 確かめたこと: `new Function(` と `eval(` は 0 件 → CSP は `'wasm-unsafe-eval'` だけでよい(`'unsafe-eval'` は要らない)。
- `vision_bundle.mjs` は使い方の記録を `https://odml.pa.googleapis.com/v1/log` へ送ろうとする(Google の案内でも「API の性能と利用の指標を送る」)。
  2 つのページの CSP は `connect-src 'self'` なので**ブラウザが止める**(来場者の情報は Google へ出ない)。CSP に Google を足さないこと。
- アプリには MediaPipe を入れない(止められない送信が端末から出るため)。アプリは WebView で `/camera.php?app=1` を開く。
- **置き場の名前に版を入れてある**(中身が変わらないので長くキャッシュされる。版を上げたら新しい名前の置き場にし、古い置き場は Old/ へ)。Main/camera-locate.js・Main/panorama-embed-admin.js の置き場の名前も直す。
- 版を上げるときは、同じ確かめ(eval・new Function・外の送信先)をしてから、この表と `scripts/check.php` のハッシュを直す。
