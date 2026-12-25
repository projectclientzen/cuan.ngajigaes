-- 1250 · Satu identitas telepon per nilai per kontak (diisi dari order Scalev; ulangan webhook dan tarik ulang aman).
create unique index identities_contact_phone on identities (contact_id, lookup_hash) where kind = 'phone';
