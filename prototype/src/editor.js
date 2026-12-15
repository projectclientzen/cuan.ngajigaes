const getFlow=()=>state.flows[stage];
const kinds={trigger:['Pemicu','Zap','green'],wait:['Jeda','Timer','amber'],condition:['Kondisi','GitBranch','blue'],message:['WooWa','MessageCircle','green'],end:['Akhir','Flag','gray'],task:['Tugas CS','UserRound','blue']};
const nodeText=n=>n.kind==='wait'?('Tunggu '+n.minutes+' menit'):n.label;
const getNode=id=>getFlow().nodes.find(n=>n.id===id);
const nextEdges=id=>getFlow().edges.filter(e=>e[0]===id);
function edit(mutator){
 undoList.push(structuredClone(getFlow()));redoList=[];mutator();trace=[];save();updateEditor()
}
function updateEditor(){
 const view=$('.view'),x=view?.scrollLeft||0,y=view?.scrollTop||0;
 if(!getNode(selected))selected=0;
 main.innerHTML=editor();
 $('.view').scrollTo(x,y)
}
function edgesSvg(){
 return getFlow().edges.map(([i,j,label])=>{
 let a=getNode(i),b=getNode(j),x1=a.x+102,y1=a.y+82,x2=b.x+102,y2=b.y;
 if(Math.abs(a.y-b.y)<68){
 let dir=a.x<b.x?1:-1;
 x1=a.x+(dir>0?204:0);y1=a.y+41;x2=b.x+(dir>0?0:204);y2=b.y+41;
 }else if(i===2&&label==='Tidak'&&b.x<a.x-110){x1=a.x+53}
 let hor=y1===y2,mx=(x1+x2)/2,my=(y1+y2)/2,c=hor?`L${x2} ${y2}`:x1===a.x?`Q${x2} ${y1} ${x2} ${y2}`:`C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
 if(x1===a.x&&!hor){mx=(x1+3*x2)/4;my=(3*y1+y2)/4}
 let on=trace.includes(i)&&trace[trace.indexOf(i)+1]===j;
 return `<path d="M${x1} ${y1} ${c}" stroke="${on?'#058a65':'#92aca3'}" stroke-width="${on?3:1.8}" fill="none" marker-end="url(#arr)"/>${label?`<rect x="${mx-22}" y="${my-11}" width="44" height="22" rx="7" fill="#fff" stroke="#d4e1da"/><text text-anchor="middle" x="${mx}" y="${my+4}" fill="#396558" font-size="12">${label}</text>`:''}`
 }).join('')
}
function nodeHtml(n){
 const [kind,symbol,color]=kinds[n.kind];
 return `<button class="node ${selected===n.id?'selected':''} ${trace.includes(n.id)?'on':''}" data-node="${n.id}" data-act="node:${n.id}" style="left:${n.x}px;top:${n.y}px"><span class="tint ${color}">${ic(symbol,17)}</span><span><small>${kind}</small><b>${esc(nodeText(n))}</b></span></button>`
}
function props(){
 let n=getNode(selected), f=getFlow();
 return `<div class="between"><h2>Properti blok</h2>${badge(kinds[n.kind][0],kinds[n.kind][2])}</div>
 <form id="props"><label>Pilih blok<select id="chooseNode">${f.nodes.map(a=>`<option value="${a.id}" ${a.id===selected?'selected':''}>${esc(nodeText(a))}</option>`).join('')}</select></label>
 ${n.kind==='wait'?`<label>Durasi (menit)<input id="minutes" type="number" required value="${n.minutes}" min="1" max="43200"></label>`:`<label>Nama blok<input required maxlength="34" id="label" value="${esc(n.label)}"></label>`}
 ${n.kind==='message'?`<label>Pesan simulasi<textarea rows="3" id="copy" maxlength="300">${esc(n.copy||'Halo {nama}, silakan cek detail produk di tautan ini. {tautan}')}</textarea></label>`:''}
 ${nextEdges(selected).map(([,j,l],k)=>`<label>Tujuan ${l?'jika '+l.toLowerCase():'berikutnya'}<select data-edge="${k}">${f.nodes.filter(a=>a.id!==n.id&&a.kind!=='trigger').map(a=>`<option value="${a.id}" ${a.id===j?'selected':''}>${esc(nodeText(a))}</option>`).join('')}</select></label>`).join('')}
 <button class="btn primary wide">${ic('Check',16)}Simpan perubahan</button>
 ${nextEdges(n.id).length?btn('add','Sisipkan blok','Plus','btn wide','type="button"'):''}
 ${n.id>=6?btn('deleteNode','Hapus blok','Trash2','btn danger wide','type="button"'):''}</form>
 <small>Geser blok di kanvas untuk mengatur posisi. Pilih tujuan untuk mengubah jalur.</small>`
}
function editor(){
 const f=getFlow(),w=Math.max(850,...f.nodes.map(n=>n.x+258)),h=Math.max(560,...f.nodes.map(n=>n.y+120));
 return title('Atur alur dan uji dengan pelanggan simulasi.',btn('flowPicker',f.name+ic('ChevronDown',15),'Workflow')+btn('simulate','Simulasikan','Play','btn primary'))+
 `<section class="panel editor"><div class="between editbar"><div class="actions">${badge('Draf lokal','amber')}<b>${f.nodes.length} blok</b></div><div class="actions">
 ${iconBtn('undo','Undo2','Urungkan')}${iconBtn('redo','Redo2','Ulangi')}<span class="vert"></span>${iconBtn('minus','Minus','Perkecil')}<small>${Math.round(zoom*100)}%</small>${iconBtn('plus','Plus','Perbesar')}${iconBtn('fit','Maximize2','Sesuaikan kanvas')}</div></div>
 <div class="workbench"><div class="view"><div class="surface" style="width:${w*zoom}px;height:${h*zoom}px"><div class="canvas" style="width:${w}px;height:${h}px;transform:scale(${zoom})">
 <svg width="${w}" height="${h}"><defs><marker id="arr" orient="auto" markerWidth="7" markerHeight="7" refX="6" refY="3"><path d="M0 0L6 3L0 6Z" fill="#729b8d"/></marker></defs><g id="lines">${edgesSvg()}</g></svg>
 ${f.nodes.map(nodeHtml).join('')}</div></div></div><div class="props">${props()}</div></div></section>${notice(trace.length?'Jalur hijau menunjukkan hasil simulasi terakhir. Seluruh perubahan tersimpan di browser ini.':'Tidak ada pesan yang dikirim. Pemeriksaan izin dan status pembayaran selalu berlaku dalam simulasi.')}`
}
function checkGraph(edges){
 const reached=new Set(),cycle=(id,path)=>{
 if(path.includes(id))return true;reached.add(id);
 return edges.filter(e=>e[0]===id).some(e=>cycle(e[1],[...path,id]))}
 if(cycle(0,[]))return 'Ada jalur yang berulang. Pilih tujuan lain.';
 if(reached.size!==getFlow().nodes.length)return 'Ada blok yang tidak dapat dicapai. Hubungkan kembali semua blok.';
 return ''
}
function insertNode(kind,index){
 const f=getFlow(),edge=nextEdges(selected)[index];if(!edge)return;
 edit(()=>{let from=getNode(selected),target=getNode(edge[1]),id=Math.max(...f.nodes.map(x=>x.id))+1;
 let x=target.x,y=target.y;
 if(Math.abs(from.y-y)<68&&target.x>from.x){
 f.nodes.forEach(n=>{if(n.x>=x)n.x+=270})
 }else{f.nodes.forEach(n=>{if(n.y>=y&&n.x===x)n.y+=146})}
 f.nodes.push({id,kind,label:kind==='task'?'Hubungi pelanggan':kind==='message'?'Kirim pesan':'Tunggu',minutes:30,x,y});
 f.edges.push([id,edge[1],'']);edge[1]=id;selected=id;});
 revealNode()
}
function revealNode(){let n=getNode(selected);$('.view').scrollTo(Math.max(0,(n.x-40)*zoom),Math.max(0,(n.y-60)*zoom))}
function simulate(id){
 let n=getNode(0),result=[],delay=0;
 trace=[];
 while(n){
  trace.push(n.id);
  if(n.kind==='condition'&&id===3){result.push(row('Data belum pasti','Ditahan'));break}
  if(n.kind==='message'&&id!==0){result.push(row(id===2?'Izin dicabut':id===3?'Status belum pasti':'Tidak lagi relevan','Diblokir'));trace.pop();break}
  if(n.kind==='wait')delay+=n.minutes;
  let edge=nextEdges(n.id)[n.kind==='condition'&&id===1?1:0];
  result.push(row(esc(nodeText(n)),edge?.[2]||'+'+delay+' mnt',n.kind==='message'?esc(n.copy||'Pesan contoh · '+n.label):''));
  n=edge?getNode(edge[1]):null
 }
 updateEditor();modal('Hasil simulasi',result.join('')+notice('Jalur di kanvas ditandai hijau. Tidak ada pesan yang dikirim.')+btn('close','Lihat jalur','Workflow','btn primary wide'))
}
let drag=null;
document.addEventListener('pointerdown',e=>{
 const el=e.target.closest('[data-node]');if(!el||e.button!==0)return;
 const node=getNode(+el.dataset.node);el.setPointerCapture(e.pointerId);
 drag={el,node,x:e.clientX,y:e.clientY,ox:node.x,oy:node.y,backup:structuredClone(getFlow()),moved:false}
});
document.addEventListener('pointermove',e=>{
 if(!drag)return;const {el,node,x,y,ox,oy}=drag;
 if(Math.abs(e.clientX-x)+Math.abs(e.clientY-y)<5&&!drag.moved)return;
 drag.moved=true;node.x=Math.max(4,Math.min($('.canvas').clientWidth-208,Math.round(ox+(e.clientX-x)/zoom)));node.y=Math.max(4,Math.min($('.canvas').clientHeight-86,Math.round(oy+(e.clientY-y)/zoom)));
 el.style.left=node.x+'px';el.style.top=node.y+'px';$('#lines').innerHTML=edgesSvg()
});
document.addEventListener('pointerup',()=>{
 if(drag?.moved){undoList.push(drag.backup);redoList=[];selected=drag.node.id;save();updateEditor()}drag=null
});
document.addEventListener('pointercancel',()=>{if(drag){state.flows[stage]=drag.backup;drag=null;updateEditor()}})

