-- 1221 · Gambar produk dari katalog Scalev (URL https; host yang boleh dimuat diatur CSP img-src).

alter table product_map add column image_url text check (image_url is null or image_url like 'https://%');
