// Di browser, CSP melarang eval. Zod 4 mencoba `new Function("")` untuk mengaktifkan jalur cepatnya; percobaan itu aman (jatuh ke
// jalur biasa) tetapi tercatat sebagai pelanggaran CSP. Modul ini dimuat PERTAMA oleh komponen klien yang memakai skema domain,
// sebelum skema dibuat, supaya zod tidak pernah menyentuh eval. Server tetap memakai JIT.
import { z } from "zod";

z.config({ jitless: true });
