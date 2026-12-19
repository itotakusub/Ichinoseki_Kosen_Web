<?php

declare(strict_types=1);

/**
 * 2 人が同じものを同時に直したとき、先の人の直しを黙って消さない(2026-12-19、段 53。調査の F031)。
 *
 * - 編集のフォームは、開いたときの中身のハッシュ(base_hash)を一緒に送る
 * - 保存の直前に今の中身のハッシュと比べ、違えば KmEditConflict を投げて **1 文字も書かない**
 * - 画面は、書きかけを残したまま「今の中身」を並べて出す。もう一度保存すると、書きかけの方で置き換わる
 *   (今の中身を見たうえで選ぶので、黙って消えることはない)
 *
 * api/md-publish.php の baseHash と同じ考え。並び順のように編集のフォームに無い値は入れない
 * (入れると、並べ替えただけで断られる)。
 *
 * ## 行の鍵ではなく名前の鍵(GET_LOCK)を使う
 *
 * 保存の関数は先頭で CREATE TABLE IF NOT EXISTS を流す。MariaDB の DDL は取引を黙って確定するので、
 * SELECT … FOR UPDATE で押さえても保存の手前で外れる。名前の鍵は DDL で外れない。
 */

/** 開いたあとに中身が変わっていた。$current は今の中身(消されていれば null) */
final class KmEditConflict extends RuntimeException
{
    /** @param array<string, mixed>|null $current */
    public function __construct(public readonly ?array $current)
    {
        parent::__construct($current === null
            ? '開いたあとに消されていたので、保存していません。'
            : '開いたあとに中身が変わったので、まだ保存していません。');
    }
}

/**
 * 編集のフォームに出している値だけのハッシュ。
 * 改行は LF にそろえる(textarea は CRLF で送られ、DB には両方が在る)。null と空文字は同じに見る。
 *
 * @param array<string, mixed> $row
 * @param list<string> $keys
 */
function km_edit_hash(array $row, array $keys): string
{
    $values = [];
    foreach ($keys as $key) {
        $value = $row[$key] ?? '';
        if (is_bool($value)) {
            $value = $value ? '1' : '0';
        }
        $values[$key] = str_replace(["\r\n", "\r"], "\n", (string) $value);
    }

    return hash('sha256', (string) json_encode($values, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE));
}

/**
 * 今の中身が、開いたときと同じときだけ $save を呼ぶ。
 * $baseHash が空(印の無いフォーム)は「違う」として断る。
 *
 * @param callable(): ?array<string, mixed> $find 今の中身
 * @param list<string> $keys
 * @param callable(): mixed $save
 */
function km_edit_save(PDO $pdo, string $lock, callable $find, array $keys, string $baseHash, callable $save): mixed
{
    $name = substr('km_edit_' . $lock, 0, 64);
    $statement = $pdo->prepare('SELECT GET_LOCK(?, 5)');
    $statement->execute([$name]);
    if ((int) $statement->fetchColumn() !== 1) {
        throw new InvalidArgumentException('ほかの人が保存しているところです。少し待ってから、もう一度保存してください。');
    }
    try {
        $current = $find();
        if ($current === null || !hash_equals(km_edit_hash($current, $keys), $baseHash)) {
            throw new KmEditConflict($current);
        }

        return $save();
    } finally {
        $pdo->prepare('SELECT RELEASE_LOCK(?)')->execute([$name]);
    }
}
