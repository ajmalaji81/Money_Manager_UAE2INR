FROM php:8.3-apache
RUN docker-php-ext-install pdo_mysql && a2enmod headers
RUN { echo 'upload_max_filesize=20M'; echo 'post_max_size=20M'; } > /usr/local/etc/php/conf.d/mm.ini
COPY index.html app.js icons.js config.js styles.css sw.js manifest.webmanifest /var/www/html/
COPY icons /var/www/html/icons
COPY api /var/www/html/api
RUN rm -f /var/www/html/api/config.php && chown -R www-data:www-data /var/www/html
