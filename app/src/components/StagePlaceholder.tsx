import { PageHeader } from "./PageHeader";
import styles from "./StagePlaceholder.module.css";

/** Halaman sementara untuk rute yang belum dibangun. Ganti seluruh isi page.tsx saat tahapnya dikerjakan. */
export function StagePlaceholder({ title, stage, note }: { title: string; stage: string; note: string }) {
  return (
    <>
      <PageHeader title={title} />
      <section className={styles.panel} aria-labelledby="tahap">
        <h2 id="tahap">Tahap berikutnya · {stage}</h2>
        <p>{note}</p>
      </section>
    </>
  );
}
