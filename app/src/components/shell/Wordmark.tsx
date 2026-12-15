import Image from "next/image";

/** Logo kata NgajiGaes (sumber: aset/brand/ngajigaes-wordmark-asli.webp). Rasio 649×144. */
export function Wordmark({ height = 30 }: { height?: number }) {
  return <Image src="/ngajigaes-wordmark.png" alt="NgajiGaes" width={Math.round((height * 649) / 144)} height={height} priority />;
}
