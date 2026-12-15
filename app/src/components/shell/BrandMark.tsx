/** Logo buku dan bintang (eksekusi/desain/ngajigaes.svg). Dekoratif: nama ada di teks di sampingnya. */
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path fill="#086656" d="M2 13Q11 13 19 21V37Q11 30 2 30Z" />
      <path fill="#0c8b6f" d="M38 13Q29 13 21 21V37Q29 30 38 30Z" />
      <path fill="#009977" d="M20 2Q18 11 10 11Q18 13 20 20Q22 13 30 11Q22 11 20 2Z" />
      <path d="M6 20Q11 21 15 24M25 24Q29 21 34 20" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
