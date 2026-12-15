const panel=(title,body,action='')=>`<section class="panel pad"><div class="between sectiontitle"><h2>${title}</h2>${action}</div>${body}</section>`;
const row=(a,b,c='',act='',cls='')=>`<${act?'button data-act="'+act+'"':'div'} class="row ${cls}"><span>${a}${c?'<small>'+c+'</small>':''}</span><strong>${b} ${act?ic('ChevronRight',14):''}</strong></${act?'button':'div'}>`;
const empty=t=>`<div class="empty">${ic('Inbox',28)}<p>${t}</p></div>`;
const notice=(txt,cls='info')=>`<div class="notice ${cls}">${ic(cls==='amber'?'TriangleAlert':'Info',17)}<span>${txt}</span></div>`;
const tabs=(opts,sel=filter,act='filter')=>`<div class="tabs">${opts.map(o=>btn(act+':'+o,o,null,'tab '+(o===sel?'active':''))).join('')}</div>`;
const tiles=items=>`<section class="tiles panel">${items.map(([k,v,s])=>`<div><p>${k}</p><b>${v}</b><small>${s||''}</small></div>`).join('')}</section>`;
function income(){return [['Omzet lunas',cur.rev],['HPP produk',-cur.cost],['Laba kotor',cur.gross],['Biaya transaksi',-cur.fees],['Belanja Meta',-cur.spend],['Kontribusi setelah iklan',cur.gross-cur.fees-cur.spend],['Beban operasional',-cur.overhead],['Laba operasional',cur.profit]]}
function finance(){return title('Laporan manajemen · '+rangeLabel[period],toolbar())+cards()+`<div class="layout">${panel('Laba rugi',income().map(([k,v],i)=>row(k,(v<0?'− ':'')+rp(Math.abs(v)),'',i===0?'paid':i===4?'go:iklan':'',[2,5,7].includes(i)?'subtotal':'')).join('')+notice('Simulasi produk digital tanpa refund. Biaya transaksi 2,5%, HPP Rp12.000 per unit, dan beban usaha Rp235.000 per hari.'),badge(stale?'Sementara':'IDR',stale?'amber':'gray'))}
 <div class="stack">${panel('Anggaran Desember',row('Pagu iklan',rp(DB.adBudget))+row('Terpakai',rp(month.spend))+`<div class="track light"><i style="width:${100*month.spend/DB.adBudget}%"></i></div>`+row('Sisa pagu',rp(DB.adBudget-month.spend))+link('go:iklan','Lihat performa iklan'))}
 ${panel('Status pembayaran',row('Lunas',cur.count,'Order unik','paid')+row('Menunggu',cur.orders.length-cur.count,'Belum masuk omzet','pending')+notice('Pencairan bank belum tersedia di data simulasi.'))}</div></div>`}
function targets(){
 let diff=month.rev-state.goal*15/31;
 return title('Desember 2026 · 15 dari 31 hari selesai',btn('editGoal','Ubah target','Pencil','btn primary'))+`<div class="layout">${panel('Laju omzet bulan ini',row('Target bulanan',rp(state.goal))+row('Realisasi',rp(month.rev),'Omzet lunas sampai 15 Desember','monthPaid')+row('Target sampai hari ke-15',rp(state.goal*15/31))+row(diff>=0?'Di depan target':'Tertinggal',rp(Math.abs(diff)),'','','subtotal')+row('Sisa target',rp(Math.max(0,state.goal-month.rev)))+row('Proyeksi akhir bulan',rp(month.rev*31/15),'Berdasarkan rata-rata omzet 15 hari')+row('Order per hari yang diperlukan',Math.ceil(Math.max(0,state.goal-month.rev)/16/(month.rev/month.count)),'Rata-rata per order '+rp(month.rev/month.count)))}${goalCard()}</div>`
}
function prodPage(){return title('Kesiapan produk dan hasil penjualan per judul.',periodBtn())+tabs(['Semua','Aktif','Diuji','Siap'])+`<section class="panel products"><div class="between"><h2>Katalog produk</h2>${badge(DB.products.length+' produk','gray')}</div>${prodHead(true)}${productsForPeriod().filter(p=>filter==='Semua'||p.status===filter).map(p=>productRow(p,true)).join('')}</section>`}
function adStats(a,s=cur){
 let stats=s.adrows.filter(x=>x.ad===a.id),sold=s.paid.filter(o=>o.ad===a.id),spend=sum(stats,'spend'),sales=sum(sold,'amount'),impressions=sum(stats,'impressions'),clicks=sum(stats,'linkClicks');
 return {...a,spend,sales,impressions,clicks,ctr:clicks/impressions*100,paid:sold.length,cpa:sold.length?spend/sold.length:null,roas:sales/spend}
}
function adStatus(a){
 if(stale)return ['Tertunda','amber'];
 if(a.paid<10||period>0)return ['Cek data','gray'];
 const old=adStats(a,prev);
 if(old.cpa&&a.cpa>=1.2*old.cpa&&a.ctr<=.8*old.ctr&&a.frequency>=1.2*a.prevFreq)return ['Cek materi','red'];
 return a.roas>=3.5?['ROAS ≥ 3,5×','green']:['Pantau','amber']
}
function adsPage(){
 const ads=DB.ads.map(a=>adStats(a)),paid=sum(ads,'paid'),sales=sum(ads,'sales');
 return title('Meta Ads × Scalev · Data per iklan, waktu akun WIB',toolbar())+
 tiles([['Belanja Meta',rp(cur.spend),'Termasuk iklan tanpa order'],['Order teratribusi',N(paid),N(cur.count-paid)+' tanpa atribusi iklan'],['CPA paid',rp(cur.spend/paid),'Biaya per order lunas'],['ROAS internal',fmt(sales/cur.spend,2)+'×','Omzet teratribusi ÷ belanja']])+
 `<section class="panel products"><div class="between"><h2>Performa per iklan</h2>${badge(stale?'Tertunda':'Meta · 23.30 WIB',stale?'amber':'green')}</div>
 <div class="tr adRow head"><span>Nama iklan</span><span>Belanja</span><span>CTR</span><span>Paid</span><span>CPA paid</span><span>ROAS</span><span>Status</span></div>${ads.map(a=>`<button class="tr adRow" data-act="ad:${a.id}"><span><b>${a.name}</b><small>${a.campaign}</small></span><span>${rp(a.spend)}</span><span>${fmt(a.ctr,2)}%</span><span>${a.paid}</span><span>${a.cpa?rp(a.cpa):'—'}</span><b>${fmt(a.roas,2)}×</b>${badge(...adStatus(a))}</button>`).join('')}</section>`+
 notice('Contoh memakai ID iklan yang sudah dipetakan. Tinjau kematangan data sebelum memutuskan budget. Klik baris untuk melihat bukti dan mencatat keputusan.')
}
function adDetail(id){
 let a=adStats(DB.ads[id]),old=adStats(a,prev),decision=state.decisions[id],ctrDown=fmt(100*(1-a.ctr/old.ctr)),freq=period===0;
 return `<div class="between">${badge(...adStatus(a))}<small>Meta Ads · AD-00${id+1}</small></div><p class="spaced">${a.campaign} / ${a.audience}</p>`+
 (stale?notice('Data Meta tertunda. Evaluasi ditahan sampai sinkronisasi selesai.','amber'):adStatus(a)[0]==='Cek materi'?notice(`Frekuensi naik dari ${fmt(a.prevFreq)} ke ${fmt(a.frequency)} dan CTR turun ${ctrDown}%. Periksa materi dan audiens sebelum menaikkan anggaran.`,'amber'):notice(a.paid?'Tinjau angka ini sebelum menentukan langkah selanjutnya.':'Belanja tetap tercatat walau belum ada order teratribusi.'))+
 row('Belanja',rp(a.spend))+row('Impresi',N(a.impressions))+row('Jangkauan',freq?N(a.impressions/a.frequency):'—','Estimasi simulasi per periode')+row('Klik tautan',N(a.clicks))+row('CTR tautan',fmt(a.ctr,2)+'%','Sebelumnya '+fmt(old.ctr,2)+'%')+row('CPC / CPM',rp(a.spend/a.clicks)+' / '+rp(1000*a.spend/a.impressions))+row('Frekuensi',freq?fmt(a.frequency,2)+'×':'—',freq?'Periode 1–15 Des':'Tidak ada data rentang ini')+row('Order lunas',a.paid,'','adOrders:'+id)+row('CPA paid',a.cpa?rp(a.cpa):'—')+row('ROAS internal',fmt(a.roas,2)+'×')+
 (decision?notice('Keputusan tersimpan · '+esc(decision)): '')+btn('decision:'+id,'Catat keputusan','SquarePen','btn primary wide',stale?'disabled':'')+'<small>Catatan lokal. Tidak mengubah iklan di Meta.</small>'
}
const searchInput=(placeholder)=>`<label class="find">${ic('Search',17)}<input id="find" type="search" placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(query)}"></label>`;
function orderList(){
 return cur.orders.filter(o=>(filter==='Semua'||o.status===filter)&&[o.id,DB.products[o.product].name,DB.contacts[o.contact].name].join(' ').toLowerCase().includes(query.toLowerCase()))
}
function pager(n,page,kind){return `<div class="pager between"><small>${n?N(page*10+1)+'–'+N(Math.min(n,(page+1)*10)):'0'} dari ${N(n)}</small><div class="actions">${btn(kind+':'+(page-1),'Sebelumnya','ChevronLeft','btn small',page?'':'disabled')}${btn(kind+':'+(page+1),'Berikutnya',null,'btn small',n>(page+1)*10?'':'disabled')}</div></div>`}
function ordersTable(){
 const list=orderList();
 return `<div class="tr orderRow head"><span>Order</span><span>Pelanggan</span><span>Produk</span><span>Nilai</span><span>Status</span></div>${list.slice(orderPage*10,orderPage*10+10).map(o=>`<button class="tr orderRow" data-act="order:${o.id}"><span><b>${o.id}</b><small>${dateLabel(o.day)}</small></span><span>${DB.contacts[o.contact].name}</span><span>${DB.products[o.product].name}</span><b>${rp(o.amount)}</b>${pill(o.status)}</button>`).join('')||empty('Order tidak ditemukan.')}${pager(list.length,orderPage,'orderPage')}`
}
function ordersPage(){return title('Transaksi Scalev · '+rangeLabel[period],toolbar())+`<div class="toolbar">${tabs(['Semua','Lunas','Menunggu'])}${searchInput('Cari order, pelanggan, produk')}</div><section class="panel products" id="results">${ordersTable()}</section>`}
const isAllowed=i=>DB.contacts[i].consent&&!state.stopped.includes(i);
function contactsTable(){
 const list=DB.contacts.filter(c=>c.name.toLowerCase().includes(query.toLowerCase())&&(filter==='Semua'||(filter==='Izin aktif')===isAllowed(c.id)));
 return `<div class="tr contactRow head"><span>Pelanggan</span><span>Order lunas</span><span>Total belanja</span><span>Izin promosi</span></div>${list.slice(contactPage*10,contactPage*10+10).map(c=>{
 let paid=DB.orders.filter(o=>o.contact===c.id&&o.status==='Lunas')
 return `<button class="tr contactRow" data-act="contact:${c.id}"><span class="prodname"><i class="avatar">${c.name.split(' ').map(n=>n[0]).join('')}</i><b>${c.name}</b></span><span>${paid.length}</span><b>${rp(sum(paid,'amount'))}</b>${isAllowed(c.id)?badge('Aktif'):badge('Nonaktif','gray')}</button>`
 }).join('')||empty('Tidak ada kontak yang cocok.')}${pager(list.length,contactPage,'contactPage')}`
}
function contactsPage(){return title('Riwayat pelanggan dan izin komunikasi · 16 Nov – 15 Des 2026',btn('tasks','Tugas CS','ListChecks','btn primary'))+`<div class="toolbar">${tabs(['Semua','Izin aktif','Nonaktif'])}${searchInput('Cari nama pelanggan')}</div><section class="panel products" id="results">${contactsTable()}</section>`}
const orderBtn=o=>row(DB.products[o.product].name,rp(o.amount),o.id+' · '+dateLabel(o.day)+' · '+o.status,'order:'+o.id);
function contactsDetail(id){
 const orders=DB.orders.filter(o=>o.contact===id);
 return badge(isAllowed(id)?'Izin promosi aktif':'Promosi nonaktif',isAllowed(id)?'green':'gray')+row('Total lunas',rp(sum(orders.filter(x=>x.status==='Lunas'),'amount')),'16 Nov – 15 Des 2026')+orders.map(orderBtn).join('')+(isAllowed(id)?btn('stop:'+id,'Hentikan promosi','CirclePause','btn wide danger'):'')
}
function tasksDetail(){return DB.tasks.map(t=>`<div class="task"><button data-act="order:${t.order}"><b>${t.title}</b><small>${t.order} · ${t.owner}</small></button>${btn('done:'+t.id,state.tasksDone.includes(t.id)?'Buka lagi':'Selesai',null,'btn small')}</div>`).join('')}
function broadcastPage(){return title('WooWa Eco · Simulasi tanpa pengiriman pesan.',btn('draft','Buat draf','Plus','btn primary'))+
 `<div class="layout">${panel('Draf broadcast',state.drafts.map((d,i)=>row(esc(d.name),badge('Draf','gray'),DB.products[d.product].name,'openDraft:'+i)).join('')||empty('Belum ada draf. Pilih produk yang ingin ditawarkan, lalu periksa audiens sebelum menyimpan.'))}
 ${panel('Kelayakan kontak',row('Kontak tercatat',DB.contacts.length)+row('Izin promosi aktif',DB.contacts.filter(c=>isAllowed(c.id)).length)+row('Tanpa izin',DB.contacts.filter(c=>!isAllowed(c.id)).length)+notice('Pembeli produk tujuan dikecualikan dari pratinjau.'))}</div>`+
 panel('Alur otomatis',state.flows.map((f,i)=>row(f.name,'Buka editor',f.nodes.length+' blok','flow:'+i)).join(''))}
function draftBody(d={name:'',product:0,body:'Halo {nama}, ada materi baru yang bisa kamu pelajari, yaitu {produk}.'}){
 return `<form id="draftForm"><label>Nama draf<input id="dname" required maxlength="60" value="${esc(d.name)}" placeholder="Misalnya, Penawaran Desember"></label>
 <label>Produk tujuan<select id="dproduct">${DB.products.filter(p=>p.status==='Aktif').map(p=>`<option value="${p.id}" ${p.id===d.product?'selected':''}>${p.name}</option>`).join('')}</select></label>
 <label>Isi pesan<textarea id="dbody" required rows="4" maxlength="600">${esc(d.body)}</textarea></label><div id="audience"></div><button class="btn primary wide">Simpan sebagai draf</button></form>`
}
function previewAudience(){
 const pid=+$('#dproduct').value,buyers=new Set(DB.orders.filter(o=>o.product===pid&&o.status==='Lunas').map(o=>o.contact)),allowed=DB.contacts.filter(c=>isAllowed(c.id)),eligible=allowed.filter(c=>!buyers.has(c.id));
 $('#audience').innerHTML=row('Tanpa izin',DB.contacts.length-allowed.length)+row('Sudah memiliki produk',allowed.length-eligible.length)+row('Calon penerima',eligible.length,'Simulasi saja','','subtotal')+notice(esc($('#dbody').value.replaceAll('{nama}',eligible[0]?.name||'Kak').replaceAll('{produk}',DB.products[pid].name)))
}
function sourcesContent(){return row('Scalev',badge('Langsung'),'Order dan pembayaran · 23.59 WIB')+row('Meta Ads',badge(stale?'Tertunda':'Terhubung',stale?'amber':'green'),'Baca saja · '+(stale?'21.30':'23.30')+' WIB')+row('WooWa Eco',badge('Terhubung'),'Pesan dan balasan · 23.58 WIB')+notice('Ini simulasi 15 Desember 2026. Tidak ada permintaan ke akun asli.')+btn('toggleStale',stale?'Pulihkan simulasi Meta':'Simulasikan Meta tertunda',stale?'RefreshCw':'WifiOff','btn wide')}
function settingsPage(){return title('Konfigurasi demo lokal.')+`<div class="layout">${panel('Integrasi data',sourcesContent())}${panel('Profil demo',row('Mas Zen','Pemilik')+row('Bisnis','NgajiGaes')+row('Zona waktu','WIB')+btn('reset','Atur ulang demo','RefreshCw','btn wide'))}</div>`}

