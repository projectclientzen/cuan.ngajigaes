'use strict';
const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s)), main=$('#main'),dialog=$('#dialog');
const N=n=>Math.round(n).toLocaleString('id-ID'),fmt=(v,d=1)=>v.toLocaleString('id-ID',{maximumFractionDigits:d,minimumFractionDigits:d}),rp=n=>'Rp'+N(n),short=n=>Math.abs(n)>=1e6?'Rp'+fmt(n/1e6,2)+' jt':rp(n);
const sum=(rows,k)=>rows.reduce((v,x)=>v+(typeof k==='function'?k(x):x[k]),0);
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
function ic(name,size=18){return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||''}</svg>`}
const btn=(a,text,icon,cl='btn',extra='')=>`<button class="${cl}" data-act="${a}" ${extra}>${icon?ic(icon,17):''}${text}</button>`;
const iconBtn=(a,ico,title,cls='icon')=>btn(a,'',ico,cls,`aria-label="${title}" title="${title}"`);
const badge=(label,c='green')=>`<span class="badge ${c}">${label}</span>`;
const pill=s=>badge(s,({Diuji:'amber',Siap:'blue',Menunggu:'amber',Selesai:'green',Diblokir:'red'})[s]);
const link=(act,label='Lihat semua')=>btn(act,label+ic('ArrowRight',15),null,'link');
const rangeLabel=['1 – 15 Des 2026','9 – 15 Des 2026','15 Des 2026'],ranges=[[15,29],[23,29],[29,29]];
let period=0,metric=0,filter='Semua',query='',orderPage=0,stale=false,stage=0,selected=1,zoom=1,trace=[],lastHistory=[],undoList=[],redoList=[],contactPage=0;
const KEY='ngajigaes-demo-v1', defaults=()=>({goal:DB.goal,flows:structuredClone(DB.flows),decisions:{},drafts:[],stopped:[],tasksDone:[],notes:{},read:false});
let state=defaults();try{Object.assign(state,JSON.parse(localStorage.getItem(KEY)||'{}'))}catch{}
function save(){try{localStorage.setItem(KEY,JSON.stringify(state))}catch{toast('Penyimpanan dibatasi browser. Perubahan hanya untuk sesi ini.')}}
const routes={
 ringkasan:['Ringkasan','LayoutDashboard','Ringkasan bisnis'],keuangan:['Keuangan','Wallet'],target:['Target bulanan','Target'],produk:['Produk & tes','BookOpen'],iklan:['Performa iklan','ChartNoAxesCombined'],kontak:['Kontak','Users'],pipeline:['Pipeline CRM','Workflow'],broadcast:['Broadcast','Send'],data:['Penjelajah data','Database'],pengaturan:['Pengaturan','Settings']};
const current=()=>Object.hasOwn(routes,location.hash.slice(1))?location.hash.slice(1):'ringkasan';
let route=current();
const brand=`<svg width="36" height="36" viewBox="0 0 40 40" fill="none" aria-hidden="true"><path fill="#086656" d="M2 13Q11 13 19 21V37Q11 30 2 30Z"/><path fill="#0c8b6f" d="M38 13Q29 13 21 21V37Q29 30 38 30Z"/><path fill="#009977" d="M20 2Q18 11 10 11Q18 13 20 20Q22 13 30 11Q22 11 20 2Z"/><path d="M6 20Q11 21 15 24M25 24Q29 21 34 20" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>`;
function shell(){
 let nav=(k)=>btn('go:'+k,routes[k][0]+(k==='pipeline'?'<span class="miniCount">4</span>':''),routes[k][1],route===k?'nav active':'nav',route===k?'aria-current="page"':'');
 $('#side').innerHTML=`<div class="brand">${brand}<b>NgajiGaes</b>${iconBtn('menu','X','Tutup menu','icon mobile')}</div>
 <nav>${[['DASHBOARD','ringkasan','keuangan','target'],['MARKETING','produk','iklan'],['CRM','kontak','pipeline','broadcast'],['LAINNYA','data','pengaturan']].map(([title,...pages])=>`<div class="navtitle">${title}</div>${pages.map(nav).join('')}`).join('')}</nav>
 <button data-act="sources" class="sourcebox"><strong>Integrasi ${ic('ChevronRight',14)}</strong>${Object.entries(DB.sources).map(([s,v],i)=>`<span><i class="dot ${i===1&&stale?'warn':''}"></i>${s}<small>${i===1&&stale?'Tertunda':v}</small></span>`).join('')}</button>
 <button data-act="profile" class="profile"><span class="avatar">MZ</span><span><b>Mas Zen</b><small>Pemilik</small></span>${ic('ChevronDown',16)}</button>`;
 $('#header').innerHTML=`${iconBtn('menu','Menu','Buka menu','icon tablet')}<div class="crumb">${ic('PanelsTopLeft',17)}<span>Dashboard</span>${ic('ChevronRight',13)}<strong>${routes[route][0]}</strong></div><div class="mbrand">${brand}NgajiGaes</div><div class="grow"></div>
 <button class="search" data-act="search">${ic('Search',16)}<span>Cari menu, produk...</span><kbd>⌘ K</kbd></button>
 <button class="demo" data-act="demo"><i></i>Data simulasi</button><span class="vert"></span>${iconBtn('notifications','Bell','Notifikasi','icon bell '+(state.read?'':'unread'))}`;
}
function summary(a,b){
 const orders=DB.orders.filter(o=>o.day>=a&&o.day<=b),paid=orders.filter(o=>o.status==='Lunas'),adrows=DB.insights.filter(o=>o.day>=a&&o.day<=b);
 const rev=sum(paid,'amount'),spend=sum(adrows,'spend'),cost=paid.length*DB.finance.unitCost,fees=Math.round(rev*DB.finance.feeRate),overhead=DB.finance.overheadDaily*(b-a+1);
 return {orders,paid,adrows,rev,spend,cost,fees,overhead,count:paid.length,gross:rev-cost,profit:rev-spend-cost-fees-overhead,mer:rev/spend,days:b-a+1}
}
const month=summary(15,29);
let cur,prev,start,end;
function summarize(){[start,end]=ranges[period];cur=summary(start,end);prev=summary(start-cur.days,start-1)}
function title(sub,actions='',name=''){
 return `<div class="title"><div><h1>${name||routes[route][2]||routes[route][0]}</h1>${sub?`<p>${sub}</p>`:''}</div><div class="actions">${actions}</div></div>`
}
const periodBtn=()=>btn('period',rangeLabel[period]+ic('ChevronDown',15),'CalendarDays');
const downloadBtn=()=>btn('export','Ekspor','Download','btn primary');
const toolbar=()=>periodBtn()+downloadBtn();
function linePath(arr,w,h,max,min=0){
 let dx=w/(arr.length-1),ys=arr.map(a=>h-h*(a-min)/(max-min||1));
 return 'M0 '+ys[0]+ys.slice(1).map((v,i)=>` C${(i+.41)*dx} ${ys[i]} ${(i+.59)*dx} ${v} ${(i+1)*dx} ${v}`).join('');
}
const daily=(k)=>Array.from({length:30},(_,i)=>summary(i,i)[k]);
function spark(k,i,color){
 let a=daily(k).slice(15),mi=Math.min(...a),mx=Math.max(...a),path=linePath(a,96,28,mx,mi);
 return `<svg class="spark" viewBox="-1 -3 99 36" preserveAspectRatio="none"><defs><linearGradient id="spark${i}" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".18"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${path} V34 H0 Z" fill="url(#spark${i})"/><path fill="none" d="${path}" stroke="${color}" stroke-width="2" stroke-linecap="round"/></svg>`
}
const kpis=[['Omzet lunas','rev','Wallet','#09866c'],['Order lunas','count','ShoppingBag','#447ccc'],['Belanja iklan','spend','Megaphone','#ce8323'],['Laba operasional','profit','TrendingUp','#8062be']];
function cards(){return `<div class="kpis">${kpis.map(([t,k,ico,color],i)=>{
 let diff=100*(cur[k]/prev[k]-1),up=diff>=0;
 return `<button class="panel kpi" data-act="kpi:${k}" style="--hue:${color}"><span class="klabel"><i>${ic(ico,17)}</i>${t}${ic('ArrowUpRight',15)}</span><b>${k==='count'?N(cur[k]):rp(cur[k])}</b><span class="kfoot">${stale&&i>1?badge('Sementara','amber'):badge(ic(up?'ArrowUpRight':'ArrowDownRight',13)+fmt(Math.abs(diff))+'%',i===2?'amber':up?'green':'red')}${period===0?spark(k,i,color):'<small>vs sebelumnya</small>'}</span></button>`
 }).join('')}</div>`}
const dateLabel=i=>i<15?(i+16)+' Nov':(i-14)+' Des';
function chart(){
 let [name,k]=kpis[metric],unit=k==='count'?'':' jt',dailyValues=daily(k),a=dailyValues.slice(start,end+1),b=dailyValues.slice(start-cur.days,start),n=a.length;
 if(n===1)return `<div class="pair">${[b[0],a[0]].map((v,i)=>`<div><b>${unit?rp(v):N(v)}</b><span style="height:${Math.max(4,145*v/Math.max(b[0],a[0]))}px;background:${i?'#07836b':'#adc1bf'}"></span>${dateLabel(28+i)}</div>`).join('')}</div>`;
 const step=k==='count'?10:Math.ceil(Math.max(...a,...b)/5/250000)*250000,max=step*5,wd=600,h=178,dx=wd/(n-1),p=linePath(a,wd,h,max),q=linePath(b,wd,h,max);
 let unitize=x=>k==='count'?N(x):x===0?'0':(x/1e6).toLocaleString('id-ID')+unit;
 return `<div class="chart"><div class="plot">${Array.from({length:6},(_,i)=>`<div class="gridline" style="top:${20*i}%"><span>${unitize((5-i)*step)}</span></div>`).join('')}<svg viewBox="0 0 600 178" preserveAspectRatio="none"><defs><linearGradient id="fill" x2="0" y2="1"><stop stop-color="#0c9870" stop-opacity=".21"/><stop offset="1" stop-color="#0c9870" stop-opacity=".01"/></linearGradient></defs>
 <path d="${p}V178H0Z" fill="url(#fill)"/><path d="${q}" fill="none" stroke="#a8b9bf" stroke-dasharray="6 5" stroke-width="2" vector-effect="non-scaling-stroke"/><path d="${p}" fill="none" stroke="#008164" stroke-width="2.7" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
 ${a.map((v,i)=>`<button class="point ${i===n-1?'last':''}" style="left:${100*i/(n-1)}%;width:${95/n}%;--y:${100-100*v/max}%" aria-label="${dateLabel(start+i)}, ${unit?rp(v):N(v)}"><i></i><span class="tooltip ${i/n>.6?'flip':''}"><b>${dateLabel(start+i)} · ${unit?rp(v):N(v)}</b>${dateLabel(start-n+i)} · ${unit?rp(b[i]):N(b[i])}</span></button>`).join('')}
 ${a.map((_,i)=>i%(n===15?2:1)?'':`<small class="tick ${i%(n===15?4:2)&&i!==n-1?'minor':''}" style="left:${100*i/(n-1)}%">${dateLabel(start+i)}</small>`).join('')}</div></div>`
}
function mosque(){
 let tower=(x,y,u)=>`<g transform="translate(${x},${y}) scale(${u})"><path d="M-6 125L-4 16H4L6 125Z M-7 18H7L5 24H-5Z M-8 37H8L5 42H-5Z M-4 15L0 0L4 15Z"/><path d="M-7 17H7M-8 36H8M0 25V34M0 43V80" fill="none" stroke="#74b99a" stroke-width=".8"/></g>`;
 let dome=(x,y,u)=>`<g transform="translate(${x},${y}) scale(${u})"><path d="M-36 43Q-46 24 -17 11Q-5 5 0 0 Q5 5 17 11 Q46 24 36 43 Z"/><path stroke="#74b99a" stroke-width=".9" opacity=".7" d="M0 0Q-32 22 -23 43M0 0Q-14 20 -9 43M0 0Q14 20 9 43M0 0Q32 22 23 43M-37 43H37M0 0V-9" fill="none"/><circle cy="-7" r="2" fill="#dfc481"/><path d="M-34 44H34V122H-34Z"/>${[-24,-12,0,12,24].map(i=>`<path d="M${i-3} 62v-9q3-7 6 0v9Z" fill="#93caab" opacity=".54"/>`).join('')}</g>`;
 return `<svg class="mosque" viewBox="0 0 360 128" preserveAspectRatio="none" aria-hidden="true"><path d="M0 78Q87 18 188 79T360 39V128H0" fill="#347b66"/><path d="M0 51Q89 119 180 72T360 64V128H0" fill="#296e5d"/>
 <circle cx="287" cy="60" r="49" fill="#f4cb76" opacity=".20"/><circle cx="287" cy="60" r="40" fill="#f7d38c" opacity=".82"/><g fill="#185948">${tower(50,29,.87)}${dome(90,55,.76)}${tower(303,28,.78)}${dome(282,63,.73)}</g><g fill="#0d503f">${tower(147,26,1)}${tower(266,19,1.12)}${dome(206,24,1.15)}${dome(149,69,.78)}${dome(260,66,.81)}</g>
 <path fill="#084a3c" d="M0 72Q62 56 143 101T360 75V128H0Z"/><path fill="#063c35" d="M0 106Q62 78 141 112T360 82V128H0Z"/>
 ${[[23,29],[74,19],[110,42],[165,12],[242,32],[336,35],[321,8]].map(([x,y])=>`<path d="M${x} ${y-3}l.8 2.5 2.5.8-2.5.6-.8 3-.7-3-2.5-.6 2.5-.8Z" fill="#f8d694"/>`).join('')}</svg>`
}
function goalCard(){
 let pct=month.rev/state.goal*100,left=Math.max(0,state.goal-month.rev);
 return `<section class="goal panel"><div class="between"><h2>Target Desember</h2>${iconBtn('editGoal','Pencil','Ubah target','icon edit')}</div>
 <div class="big">${fmt(pct)}<em>%</em></div><p>${rp(month.rev)} <span>dari ${rp(state.goal)}</span></p>
 <div class="track"><i style="width:${Math.min(100,pct)}%"></i></div>
 <div class="daily">${ic('Target',16)}${left?`Perlu <b>${rp(Math.ceil(left/16))}</b> / hari`:'Target tercapai'}</div>${mosque()}</section>`
}
function cover(p){return `<i class="cover" style="--book:${p.color}">${p.id===0?'365':ic('BookOpen',15)}<small>✦</small></i>`}
function productsForPeriod(){
 return DB.products.map(p=>{let rows=cur.paid.filter(o=>o.product===p.id);return {...p,count:rows.length,rev:sum(rows,'amount'),spend:sum(cur.adrows.filter(x=>DB.ads[x.ad].product===p.id),'spend')}}).sort((a,b)=>b.rev-a.rev)
}
function productRow(p,full=false){return `<button class="tr productRow ${full?'full':''}" data-act="product:${p.id}"><span class="prodname">${cover(p)}<span><b>${p.name}</b><small>${p.kind}</small></span></span>${full?pill(p.status):''}<span>${p.count}</span><b>${rp(p.rev)}</b>${full?`<span>${rp(p.spend)}</span>`:''}${ic('ChevronRight',15)}</button>`}
const prodHead=full=>`<div class="tr productRow head ${full?'full':''}"><span>Produk</span>${full?'<span>Status</span>':''}<span>Terjual</span><span>Omzet</span>${full?'<span>Belanja</span>':''}<span></span></div>`;
function priorities(){
 let count=DB.tasks.filter(x=>!state.tasksDone.includes(x.id)).length;
 return [[count+' tugas CS terbuka','Tindak lanjuti order tertunda','Clock','amber','tasks'],[stale?'Sinkron iklan tertunda':'Periksa performa iklan',stale?'Cek koneksi Meta Ads':period?'Lihat data periode terpilih':'1 materi perlu ditinjau','Megaphone','red',stale?'sources':period?'go:iklan':'ad:3'],['1 produk siap diuji','Jurnal Syukur Harian','FlaskConical','blue','product:5']].filter((_,i)=>i||count).map(([a,b,c,d,f])=>`<button class="priority" data-act="${f}"><i class="tint ${d}">${ic(c)}</i><span><b>${a}</b><small>${b}</small></span>${ic('ChevronRight',15)}</button>`).join('')
}
function home(){return title('Selasa, 15 Desember 2026 · Diperbarui 23.59 WIB',toolbar())+cards()+`
<div class="layout"><section class="panel trends"><div class="between"><h2>Tren ${kpis[metric][0].toLowerCase()}</h2>${btn('metrics',kpis[metric][0]+ic('ChevronDown',14),null,'btn small')}</div>
 <div class="legend"><span></span>Periode ini <span></span>Periode sebelumnya</div>${chart()}</section>${goalCard()}
 <section class="panel products"><div class="between"><h2>Produk terlaris</h2>${link('go:produk')}</div>${prodHead(false)}${productsForPeriod().slice(0,4).map(p=>productRow(p)).join('')}</section>
 <section class="panel focus"><div class="between"><h2>Perlu perhatian</h2><span class="totalDot">${state.tasksDone.length===6?2:3}</span></div>${priorities()}${link('tasks','Buka tugas CS')}</section></div>`}

