"""Generate deterministic fictional data for a closed 15 December demo."""
import json,random,datetime as dt
from pathlib import Path
r=random.Random(129)
products=[
 ('365 Hari Bersama Al-Qur’an','365 Hari','E-book',99000,'Aktif','#0c6453'),
 ('Fiqih Thaharah','Thaharah','E-book',79000,'Aktif','#9b553a'),
 ('Ngaji Pernikahan','Pernikahan','Kelas',149000,'Aktif','#3e5276'),
 ('Istri Prioritas Allah','Prioritas','E-book',89000,'Diuji','#885676'),
 ('Panduan Fiqih Umroh','Umroh','E-book',69000,'Diuji','#807140'),
 ('Jurnal Syukur Harian','Syukur','Jurnal',59000,'Siap','#377984')]
data=dict(asOf='2026-12-15T23:59:00+07:00',sources={'Scalev':'23.59','Meta Ads':'23.30','WooWa':'23.58'},goal=80000000,adBudget=24000000,products=[dict(id=i,name=a,short=b,kind=c,price=d,status=e,color=f) for i,(a,b,c,d,e,f) in enumerate(products)])
data['ads']=[dict(id=i,name=n,product=i if i<5 else 3,campaign=['Baca Setiap Hari','Ibadah Praktis','Kelas Keluarga','Keluarga Muslim','Persiapan Umroh','Keluarga Muslim'][i],audience=['Broad 25–44','Broad 21–45','Video viewers','Broad 25–44','Interest Umrah','Retargeting'][i],frequency=[1.8,2.1,1.7,3.7,2.3,2.6][i],prevFreq=[1.7,1.9,1.6,2.4,2,2.1][i]) for i,n in enumerate(['Konsisten 1 Halaman','Cara Bersuci','Siap Menikah','Cerita Seorang Istri','Bekal ke Tanah Suci','Tanya Jawab Keluarga'])]
data['contacts']=[dict(id=i,name=a+' '+b,consent=i%5!=0) for i,(a,b) in enumerate([(a,b) for a in 'Nadia Faris Salma Rani Reza Aulia Dimas Nabila Rahma Hasan Fitri Arif Aisyah Yusuf Hanif Syifa Dian Dini Ridwan Fina Nizar Rina Yoga Dea Zaki Siti Alya Diah Bagas Aldi'.split() for b in 'Ramadhan Nur Azizah Putra Rahman Fikri Safitri Hakim Lestari Hanafi Amalia Wijaya Ilham Zahra Hidayat Pratama'.split()])]
orders=[];insights=[]
for i,num in enumerate([21,26,24,29,27,33,31,25,26,35,30,28,29,33,35, 23,28,26,33,30,38,34,29,35,41,37,38,44,39,48]):
 date=str(dt.date(2026,11,16)+dt.timedelta(days=i))
 for j in range(num+([1,2,1,0,2][i%5] if i<29 else 6)):
  pid=r.choices(range(5),weights=[36,26,17,13,8])[0]
  orders.append(dict(id='NG'+str(14801+len(orders)),day=i,date=date,product=pid,contact=(len(orders)*97)%480,amount=products[pid][3],ad=pid if r.random()<.82 else None,status='Lunas' if j<num else 'Menunggu'))
 for ad in range(6):
  spend=int([233,150,120,108,62,21][ad]*(num/30)**.55*r.uniform(.89,1.12)*(1 if i<15 else (1.52 if ad==3 else 1.07)))*1000
  impressions=round(spend/r.uniform(19,27))
  insights.append(dict(day=i,date=date,ad=ad,spend=spend,impressions=impressions,linkClicks=round(impressions*r.uniform(.016,.032)*(.53 if i>=15 and ad==3 else 1))))
data['orders']=orders[::-1];data['insights']=insights
data['scenarios']=['Belum bayar','Sudah lunas','Izin dicabut','Status tertunda']
data['flows']=[]
for name,trigger,delay,condition,action,done in [
 ('Pengingat pembayaran','Order dibuat',60,'Belum lunas?','Kirim pengingat bayar','Sudah lunas'),
 ('Checkout terhenti','Checkout ditinggalkan',30,'Masih terhenti?','Kirim tautan checkout','Sudah ada order'),
 ('Upsell paket','Akses produk aktif',2880,'Layak upgrade?','Tawarkan paket lengkap','Lewati penawaran'),
 ('Cross-sell produk','Akses produk aktif',10080,'Belum punya produk?','Tawarkan buku pelengkap','Produk sudah dimiliki')]:
 nodes=[]
 for k,(kind,title,x,y) in enumerate([('trigger',trigger,52,56),('wait','Tunggu',322,56),('condition',condition,592,56),('message',action,592,236),('end',done,322,236),('end','Selesai',592,404)]):
  nodes.append(dict(id=k,kind=kind,label=title,x=x,y=y,minutes=delay if kind=='wait' else 0))
 data['flows'].append(dict(name=name,nodes=nodes,edges=[[0,1,''],[1,2,''],[2,3,'Ya'],[2,4,'Tidak'],[3,5,'']]))
data['tasks']=[dict(id=i,title=['Tindak lanjuti order','Periksa pembayaran','Verifikasi izin'][i%3],order=o['id'],owner=['Nisa','Ayu','Farhan'][i%3]) for i,o in enumerate(data['orders'][:6])]
data['finance']={'unitCost':12000,'feeRate':0.025,'overheadDaily':235000}
Path(__file__).resolve().parents[1].joinpath('data/demo.json').write_text(json.dumps(data,ensure_ascii=False,indent=2))
print(sum(o['amount'] for o in orders if o['day']>=15 and o['status']=='Lunas'))
