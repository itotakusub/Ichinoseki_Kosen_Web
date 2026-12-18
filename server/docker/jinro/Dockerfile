# 人狼ゲーム(段 16、2026-11-16)の PHP + Apache。web(docker/php/Dockerfile)とは別のイメージ・別のコンテナ。
#
# **土台は web と同じ digest にそろえる。** PHP の修正版が出たときに 2 か所を同じ値へ上げる
# (scripts/update-containers.ps1 と check-updates.sh はどちらの Dockerfile も読む)。
# タグ(8.4-apache)は check-updates.sh が「8.4 の修正版が出たか」を読むために残す。
FROM php:8.4-apache@sha256:db8dc42d99cf6e968d1c0279d5d06f3aa505841e0b20eca41ef91965d90dc60c

# 使う拡張は pdo_mysql だけ(mbstring は土台に入っている)。web と違い mysqli・GD・rewrite・status は入れない
RUN docker-php-ext-install pdo_mysql \
    && php -m | grep -qx pdo_mysql \
    && php -m | grep -qx mbstring

# Apache の設定(公開するのは /var/www/jinro/public だけ。中身はファイルの注記)
COPY docker/jinro/apache-jinro.conf /etc/apache2/sites-available/000-default.conf
COPY docker/jinro/apache-jinro-global.conf /etc/apache2/conf-enabled/zz-jinro.conf
# PHP の設定(php.ini は読まないので、決めたい値はここに書く)
COPY docker/jinro/php-jinro.ini /usr/local/etc/php/conf.d/99-jinro.ini

# セッションの置き場。compose が名前付きのボリューム(km_jinro_sessions)を重ねる。
# **空のボリュームは最初の起動でここの持ち主と権限を写し取る**ので、www-data・700 で作っておく
RUN mkdir -p /var/lib/jinro-sessions \
    && chown www-data:www-data /var/lib/jinro-sessions \
    && chmod 700 /var/lib/jinro-sessions

WORKDIR /var/www/jinro
