import { DataTable, Notice, Panel, type Column } from "@/components/ui";
import { fmtDate, pct, rp } from "@/domain/format";
import type { TargetDetail, TargetPnl, TargetPnlDay } from "@/types/api";
import styles from "./target.module.css";

const cell = (v: string | null) => (v === null ? "tertunda" : rp(Number(v)));

export function PnlPanel({ pnl, target }: { pnl: TargetPnl; target: TargetDetail }) {
  const goal = Number(target.goal);
  const columns: Column<TargetPnlDay>[] = [
    {
      key: "date",
      header: "Tanggal",
      width: "1fr",
      cell: (d) => (
        <>
          <b>{fmtDate(`${d.date}T12:00:00+07:00`)}</b>
          {d.today ? <small>berjalan</small> : null}
        </>
      ),
    },
  ];
  if (pnl.show_finance) columns.push({ key: "revenue", header: "Omzet lunas", cell: (d) => cell(d.revenue) });
  if (pnl.show_spend) columns.push({ key: "spend", header: "Belanja Meta", cell: (d) => cell(d.ad_spend) });
  if (pnl.show_finance) {
    columns.push({ key: "gross", header: "Gross profit", cell: (d) => cell(d.gross_profit) });
    columns.push({
      key: "cum",
      header: "Akumulasi vs target",
      width: "1.4fr",
      cell: (d) => (
        <>
          <b>{cell(d.cumulative)}</b>
          {d.cumulative !== null && goal > 0 ? (
            <small>
              {pct((Number(d.cumulative) / goal) * 100)} · {Number(d.cumulative) >= goal ? "Lebih" : "Kurang"} {rp(Math.abs(goal - Number(d.cumulative)))}
            </small>
          ) : null}
        </>
      ),
    });
  }
  return (
    <div id="pnl" className={styles.pnl}>
      <Panel title="PnL harian">
        {pnl.show_finance && goal > 0 && target.basis !== "gross_profit" ? (
          <Notice className={styles.note}>
            Target bulan ini berdasar {target.basis === "net_sales" ? "penjualan bersih" : "omzet lunas"}. Akumulasi di tabel adalah gross profit, dibandingkan dengan angka target yang sama.
          </Notice>
        ) : null}
        <div className={styles.scroll} role="region" aria-label="Tabel PnL harian" tabIndex={0}>
          <div style={{ minWidth: columns.length * 116 }}>
            <DataTable caption="PnL harian per tanggal WIB" columns={columns} rows={[...pnl.days].reverse()} getKey={(d) => d.date} />
          </div>
        </div>
      </Panel>
    </div>
  );
}
