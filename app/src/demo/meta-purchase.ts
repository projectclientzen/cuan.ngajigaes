// Fixture sintetis "menurut Meta" untuk demo dan seed: pengali per iklan, bukan angka akun asli.
// Sengaja lebih murah hati daripada omzet internal agar ada hari ketika klaim Meta melebihi uang masuk.
const CLAIMED_ROAS = [4.4, 3.2, 5.0, 2.2, 3.0, 1.5];
const AVG_ORDER = 135_000;

export function demoMetaClaim(ad: number, spend: number): { purchases: number; purchaseValue: number } {
  const purchaseValue = Math.round((spend * CLAIMED_ROAS[ad % CLAIMED_ROAS.length]!) / 1000) * 1000;
  return { purchases: Math.round(purchaseValue / AVG_ORDER), purchaseValue };
}
