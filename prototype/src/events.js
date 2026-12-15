let timeout,editDraft=-1;
function toast(msg){let t=$('#toast');t.textContent=msg;t.className='show';clearTimeout(timeout);timeout=setTimeout(()=>t.className='',3000)}
function closeDialog(){if(dialog.open)dialog.close()}
function modal(name,body){
 dialog.innerHTML=`<div class="between dHead"><h2>${esc(name)}</h2>${iconBtn('close','X','Tutup')}</div><div class="dBody">${body}</div>`;
 dialog.setAttribute('aria-label',name);if(!dialog.open)dialog.showModal();dialog.scrollTop=0
}
function picker(title,items,action,index){
 modal(title,items.map((t,i)=>row(esc(t),i===index?ic('Check'):'' ,'',action+':'+i)).join(''))
}
function render(){
 summarize();shell();
 let body=({ringkasan:home,keuangan:finance,target:targets,produk:prodPage,iklan:adsPage,kontak:contactsPage,pipeline:editor,broadcast:broadcastPage,data:ordersPage,pengaturan:settingsPage})[route]();
 main.innerHTML=(stale&&['ringkasan','iklan','keuangan'].includes(route)?`<div class="warning">${ic('TriangleAlert',16)}<span>Biaya Meta terakhir 21.30 WIB. Laba sementara, saran iklan ditahan.</span>${link('sources','Periksa')}</div>`:'')+body;
 document.title=routes[route][0]+' · NgajiGaes'
}
function go(r,kind='Semua'){
 closeDialog();document.body.classList.remove('open');filter=kind;query='';orderPage=contactPage=0;
 if(route!==r)history.pushState(null,'','#'+r);route=r;render();window.scrollTo(0,0);
 if(r==='pipeline'){zoom=Math.min(1,$('.view').clientWidth/850);if(zoom<.57)zoom=.64;updateEditor()}
}
window.addEventListener('hashchange',()=>{if(route!==current())go(current())});
window.addEventListener('popstate',()=>{route=current();go(route)});
function searchResults(s){
 const list=[...Object.keys(routes).map(k=>[routes[k][0],'Menu','go:'+k]),...DB.products.map(p=>[p.name,'Produk','product:'+p.id]),...DB.orders.filter(o=>s.length>2&&o.id.toLowerCase().includes(s.toLowerCase())).slice(0,10).map(o=>[o.id,'Order','order:'+o.id])];
 $('#matches').innerHTML=list.filter(x=>x[0].toLowerCase().includes(s.toLowerCase())).slice(0,14).map(([a,b,c])=>row(a,b,'',c)).join('')||empty('Tidak ada hasil.')
}
function exportCSV(){
 let rows;
 if(route==='iklan')rows=[['Iklan','Belanja','Impresi','Klik tautan','Order lunas','Omzet teratribusi'],...DB.ads.map(a=>{let d=adStats(a);return [a.name,d.spend,d.impressions,d.clicks,d.paid,d.sales]})]
 else if(route==='data')rows=[['Order','Tanggal','Kontak','Produk','Status','Nilai'],...orderList().map(o=>[o.id,o.date,DB.contacts[o.contact].name,DB.products[o.product].name,o.status,o.amount])]
 else rows=[['Laporan simulasi',rangeLabel[period]],['Status belanja',stale?'Tertunda':'Lengkap'],['Order lunas',cur.paid.length],...income(),...productsForPeriod().map(p=>[p.name,p.rev])];
 const csv=rows.map(r=>r.map(c=>'"'+String(c).replaceAll('"','""')+'"').join(';')).join('\r\n');
 const a=document.createElement('a');a.download='Simulasi-NgajiGaes-'+route+'-'+period+'.csv';a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);toast('Laporan simulasi diekspor.')
}
function action(code){
 let [act,arg]=code.split(':'),id=+arg,f=getFlow();
 if(act==='go'){go(arg);return}
 if(act==='menu'){document.body.classList.toggle('open');return}
 if(act==='close'){closeDialog();return}
 if(act==='profile'||act==='demo'){modal('Mode simulasi',notice('Mas Zen · Pemilik NgajiGaes. Semua nama, transaksi dan status koneksi merupakan data contoh. Perubahan tersimpan lokal jika browser mengizinkan.')+row('Kelola simulasi','Pengaturan','','go:pengaturan')+row('Lihat integrasi','3 sumber','','sources'));return}
 if(act==='sources'){modal('Kesehatan integrasi',sourcesContent());return}
 if(act==='toggleStale'){stale=!stale;closeDialog();render();toast(stale?'Simulasi Meta tertunda aktif.':'Data simulasi Meta pulih.');return}
 if(act==='notifications'){state.read=true;save();shell();modal('Notifikasi',priorities());return}
 if(act==='search'){modal('Pencarian cepat','<input autofocus id="quick" placeholder="Cari menu, produk atau ID order"><div id="matches"></div>');searchResults('');$('#quick').focus();return}
 if(act==='period'){picker('Pilih periode',rangeLabel,'setPeriod',period);return}
 if(act==='metrics'){picker('Metrik grafik',kpis.map(x=>x[0]),'setMetric',metric);return}
 if(act==='setPeriod'||act==='setMetric'){if(act==='setPeriod'){period=id;orderPage=0}else metric=id;closeDialog();render();return}
 if(act==='export'){exportCSV();return}
 if(act==='editGoal'){modal('Target Desember 2026',`<form id="targetForm"><label>Target omzet lunas (Rp)<input type="number" id="goal" min="100000" step="1" max="999999999999" value="${state.goal}" required></label><div id="estimate"></div><button class="btn primary wide">Simpan target demo</button></form>`);estimate();return}
 if(act==='monthPaid'){period=0;go('data','Lunas');return}
 if(act==='paid'||act==='pending'){go('data',act==='paid'?'Lunas':'Menunggu');return}
 if(act==='kpi'){
 if(arg==='spend')go('iklan');
 else if(arg==='profit')go('keuangan');
 else go('data','Lunas');return}
 if(act==='filter'){filter=arg;orderPage=contactPage=0;render();return}
 if(act==='orderPage'||act==='contactPage'){if(act==='orderPage')orderPage=id;else contactPage=id;render();window.scrollTo(0,0);return}
 if(act==='product'){
 const p=productsForPeriod().find(x=>x.id===id);
 modal(p.name,`<div class="prodname">${cover(p)}${pill(p.status)} ${p.kind}</div>`+row('Harga satuan',rp(p.price))+row('Terjual',p.count,rangeLabel[period])+row('Omzet',rp(p.rev))+row('Belanja Meta',rp(p.spend))+(p.status==='Diuji'?notice('Tes materi berjalan. Bandingkan performa iklan dan order lunas sebelum mengambil keputusan.'):p.status==='Siap'?notice('Produk siap diuji. Tentukan hipotesis, target CPA, dan pagu sebelum memulai.'): '')+btn('productOrders:'+id,'Lihat order lunas','FileText','btn wide'));return}
 if(act==='productOrders'){go('data','Lunas');query=DB.products[id].name;render();return}
 if(act==='order'){
 const o=DB.orders.find(x=>x.id===arg);
 modal('Order '+o.id,pill(o.status)+row('Tanggal',dateLabel(o.day)+' 2026')+row('Produk',DB.products[o.product].name)+row('Total',rp(o.amount))+row('Pelanggan',DB.contacts[o.contact].name,'','contact:'+o.contact)+row('Iklan',o.ad===null?'Tanpa atribusi':DB.ads[o.ad].name,'',o.ad===null?'':'ad:'+o.ad)+notice(o.status==='Lunas'?'Terhitung satu kali dalam omzet lunas.':'Belum masuk omzet. Pastikan status terbaru sebelum mengingatkan pelanggan.'));return}
 if(act==='ad'){modal(DB.ads[id].name,adDetail(id));return}
 if(act==='adOrders'){modal('Order teratribusi',cur.paid.filter(o=>o.ad===id).map(orderBtn).join('')||empty('Belum ada order lunas.'));return}
 if(act==='decision'){modal('Catat keputusan',`<form id="decision" data-id="${id}"><label>Tindakan<select id="pick"><option>Pantau</option><option>Uji materi baru</option><option>Evaluasi budget</option><option>Tunda</option></select></label><label>Alasan<textarea rows="3" required id="reason" maxlength="200"></textarea></label><button class="btn primary wide">Simpan catatan lokal</button></form>`);return}
 if(act==='contact'){modal(DB.contacts[id].name,contactsDetail(id));return}
 if(act==='stop'){state.stopped.push(id);save();render();action('contact:'+id);return}
 if(act==='tasks'){modal('Tugas CS',tasksDetail());return}
 if(act==='done'){state.tasksDone=state.tasksDone.includes(id)?state.tasksDone.filter(x=>x!==id):[...state.tasksDone,id];save();render();action('tasks');return}
 if(act==='draft'||act==='openDraft'){editDraft=act==='draft'?-1:id;modal('Draf broadcast',draftBody(state.drafts[editDraft]));previewAudience();return}
 if(act==='reset'){modal('Atur ulang simulasi?',notice('Draf, target, alur, dan catatan lokal akan kembali ke kondisi awal.','amber')+btn('confirmReset','Atur ulang','RefreshCw','btn wide danger'));return}
 if(act==='confirmReset'){state=defaults();save();stage=0;selected=1;undoList=[];redoList=[];trace=[];period=metric=0;stale=false;go('ringkasan');return}
 if(act==='node'){selected=id;$$('.node').forEach(n=>n.classList.toggle('selected',+n.dataset.node===id));$('.props').innerHTML=props();return}
 if(act==='flowPicker'){picker('Pilih alur',state.flows.map(x=>x.name),'flow',stage);return}
 if(act==='flow'){stage=id;undoList=[];redoList=[];selected=1;trace=[];go('pipeline');return}
 if(['plus','minus','fit'].includes(act)){zoom=act==='fit'?Math.min(1,$('.view').clientWidth/$('.canvas').clientWidth,$('.view').clientHeight/$('.canvas').clientHeight):Math.max(.35,Math.min(1.6,zoom+(act==='minus'?-.1:.1)));updateEditor();if(act==='fit')$('.view').scrollTo(0,0);return}
 if(act==='undo'||act==='redo'){let [from,to]=act==='undo'?[undoList,redoList]:[redoList,undoList];if(!from.length){toast('Tidak ada perubahan.');return}to.push(structuredClone(f));state.flows[stage]=from.pop();trace=[];save();updateEditor();return}
 if(act==='add'){modal('Sisipkan setelah blok ini',nextEdges(selected).map((e,i)=>`<p class="spaced">${e[2]||'Berikutnya'} → ${esc(nodeText(getNode(e[1])))}</p>`+['task','wait','message'].map(k=>row(kinds[k][0],ic('Plus'),'','insert:'+k+':'+i)).join('')).join(''));return}
 if(act==='insert'){closeDialog();insertNode(arg,+code.split(':')[2]);return}
 if(act==='deleteNode'&&selected>=6){
 const out=nextEdges(selected)[0];
 edit(()=>{f.edges=f.edges.filter(e=>e[0]!==selected);f.edges.forEach(e=>{if(e[1]===selected)e[1]=out[1]});f.nodes=f.nodes.filter(n=>n.id!==selected);selected=out[1]});return}
 if(act==='simulate'){picker('Pilih kondisi pelanggan',[[...DB.scenarios],['Masih terhenti','Sudah ada order','Izin dicabut','Status tertunda'],['Layak upgrade','Tidak layak','Izin dicabut','Status tertunda'],['Belum punya produk','Sudah memiliki','Izin dicabut','Status tertunda']][stage],'trial',-1);return}
 if(act==='trial'){simulate(id);return}
}
function estimate(){const val=+$('#goal').value;$('#estimate').innerHTML=val?row('Realisasi',rp(month.rev))+row('Pencapaian',fmt(month.rev/val*100)+'%')+row('Perlu per hari',rp(Math.max(0,Math.ceil((val-month.rev)/16))),'16 hari tersisa'):''}
document.addEventListener('click',e=>{let b=e.target.closest('[data-act]');if(b&&!b.disabled)action(b.dataset.act);if(e.target.id==='veil')document.body.classList.remove('open');if(e.target===dialog){let r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeDialog()}});
document.addEventListener('input',e=>{
 let id=e.target.id;if(id==='quick')searchResults(e.target.value);if(id==='goal')estimate();if(id==='find'){query=e.target.value;orderPage=contactPage=0;$('#results').innerHTML=route==='data'?ordersTable():contactsTable()}
 if(['dbody','dproduct'].includes(id))previewAudience()
});
document.addEventListener('change',e=>{if(e.target.id==='chooseNode'){action('node:'+e.target.value);revealNode()}});
document.addEventListener('submit',e=>{
 e.preventDefault();
 if(e.target.id==='targetForm'){state.goal=+$('#goal').value;closeDialog();save();render();toast('Target Desember diperbarui.')}
 if(e.target.id==='draftForm'){let draft={name:$('#dname').value,product:+$('#dproduct').value,body:$('#dbody').value};if(editDraft===-1)state.drafts.unshift(draft);else state.drafts[editDraft]=draft;closeDialog();save();render();toast('Draf tersimpan. Tidak ada pesan dikirim.')}
 if(e.target.id==='decision'){let id=e.target.dataset.id;state.decisions[id]=$('#pick').value+' · '+$('#reason').value;save();action('ad:'+id)}
 if(e.target.id==='props'){
 const edges=structuredClone(getFlow().edges);$$('[data-edge]').forEach((sel,i)=>edges.filter(e=>e[0]===selected)[i][1]=+sel.value);
 let err=checkGraph(edges);if(err)return toast(err);
 edit(()=>{let n=getNode(selected);if($('#minutes'))n.minutes=+$('#minutes').value;if($('#label'))n.label=$('#label').value;if($('#copy'))n.copy=$('#copy').value;getFlow().edges=edges});toast('Draf alur tersimpan.')
 }
});
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();action('search')}if(e.key==='Escape')document.body.classList.remove('open')});
render();if(route==='pipeline')go(route)

