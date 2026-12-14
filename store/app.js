const PRODUCTS=[
{id:'phones',name:'أحدث الهواتف الذكية',cat:'هواتف',icon:'📱',desc:'تشكيلة هواتف ذكية حديثة. اسألنا عن الموديلات المتوفرة اليوم.'},
{id:'accessories',name:'إكسسوارات الهواتف',cat:'إكسسوارات',icon:'🎧',desc:'جرابات، حمايات شاشة، شواحن، سماعات وإكسسوارات متنوعة.'},
{id:'screen',name:'استبدال الشاشات',cat:'صيانة',icon:'🔧',desc:'استبدال شاشات الهواتف باحترافية.'},
{id:'battery',name:'استبدال البطاريات',cat:'صيانة',icon:'🔋',desc:'استبدال بطاريات الهواتف.'},
{id:'software',name:'البرمجة وإصلاح البرمجيات',cat:'صيانة',icon:'💻',desc:'برمجة الهواتف وإصلاح مشاكل السوفتوير.'},
{id:'unlock',name:'فتح الشبكات',cat:'صيانة',icon:'🔓',desc:'فتح شبكات الهواتف المقفلة.'},
{id:'charge',name:'شحن الرصيد',cat:'خدمات',icon:'⚡',desc:'شحن رصيد لجميع الشبكات.'},
{id:'repair',name:'صيانة عامة للهواتف',cat:'صيانة',icon:'🛠️',desc:'فحص وصيانة أعطال الهواتف الذكية.'}];
const META_PRODUCTS={
'ABT-001':'هاتف Samsung Galaxy A15','ABT-002':'هاتف Samsung Galaxy A25',
'ABT-003':'هاتف Xiaomi Redmi Note 13','ABT-004':'هاتف Tecno Spark 20',
'ABT-005':'هاتف Infinix Hot 40','ABT-006':'شاحن سريع','ABT-007':'جراب هاتف',
'ABT-008':'زجاج حماية شاشة','ABT-009':'سماعات بلوتوث','ABT-010':'كابل شحن',
'ABT-011':'استبدال الشاشات','ABT-012':'استبدال البطاريات',
'ABT-013':'البرمجة وإصلاح البرمجيات','ABT-014':'فتح الشبكات'};
function importMetaProducts(){try{const q=new URLSearchParams(location.search).get('products');if(!q)return;
 const c=cart();let changed=false;
 q.split(',').forEach(part=>{const m=part.trim().match(/^([A-Za-z0-9_-]+)(?::(\d+))?$/);if(!m)return;
  const id=m[1].toUpperCase(),qty=Math.min(99,Math.max(1,parseInt(m[2]||'1',10)||1));
  c[id]=qty;changed=true});
 if(changed)save(c)}catch(e){}}
const WA='967770937093';
const cart=()=>JSON.parse(localStorage.getItem('atm_cart')||'{}');
const save=c=>{localStorage.setItem('atm_cart',JSON.stringify(c));badge()};
function badge(){const n=Object.values(cart()).reduce((a,b)=>a+b,0);document.querySelectorAll('.cart-count').forEach(e=>e.textContent=n)}
function add(id){const c=cart();c[id]=(c[id]||0)+1;save(c);alert('أُضيف إلى العربة ✅')}
function setQty(id,q){const c=cart();if(q<1)delete c[id];else c[id]=q;save(c);renderCart()}
function cartItems(){const c=cart();return Object.entries(c).map(([id,q])=>{const p=PRODUCTS.find(x=>x.id===id);return{id,q,icon:p?p.icon:'🛍️',name:p?p.name:(META_PRODUCTS[id]?META_PRODUCTS[id]+' ('+id+')':id)}})}
function renderProducts(f='الكل',q=''){const el=document.getElementById('products');if(!el)return;
 el.innerHTML=PRODUCTS.filter(p=>(f==='الكل'||p.cat===f)&&p.name.includes(q)).map(p=>`
 <article class="card"><div class="icon">${p.icon}</div><h3>${p.name}</h3><p>${p.desc}</p>
 <p class="price">السعر عند التواصل</p><div class="row">
 <button onclick="add('${p.id}')">أضف للعربة</button>
 <button class="ghost" onclick="detail('${p.id}')">التفاصيل</button></div></article>`).join('')||'<p>لا نتائج</p>'}
function detail(id){const p=PRODUCTS.find(x=>x.id===id);const d=document.getElementById('detail');
 d.innerHTML=`<h2>${p.icon} ${p.name}</h2><p>${p.desc}</p><p class="price">السعر عند التواصل</p>
 <button onclick="add('${p.id}')">أضف للعربة</button> <button class="ghost" onclick="document.getElementById('detail').close()">إغلاق</button>`;d.showModal()}
function renderCart(){const el=document.getElementById('cart');if(!el)return;const items=cartItems();
 el.innerHTML=items.length?items.map(p=>`<div class="line"><span>${p.icon} ${p.name}</span>
 <span><button onclick="setQty('${p.id}',${p.q-1})">−</button> ${p.q} <button onclick="setQty('${p.id}',${p.q+1})">+</button></span></div>`).join('')
 :'<p>عربتك فارغة. <a href="index.html">تصفح المنتجات</a></p>'}
function submitOrder(e){e.preventDefault();const items=cartItems();if(!items.length){alert('العربة فارغة');return}
 const f=new FormData(e.target);
 const lines=['طلب جديد من متجر ابوتميم للهواتف الذكية','',...items.map(p=>`• ${p.name} × ${p.q}`),'',
 `الاسم: ${f.get('name')}`,`الهاتف: ${f.get('phone')}`,`العنوان: ${f.get('address')||'-'}`,
 `ملاحظات: ${f.get('notes')||'-'}`,'السعر: عند التواصل'];
 window.open(`https://wa.me/${WA}?text=${encodeURIComponent(lines.join('\n'))}`,'_blank')}
document.addEventListener('DOMContentLoaded',()=>{importMetaProducts();badge();renderProducts();renderCart();
 const s=document.getElementById('search');if(s)s.oninput=()=>renderProducts(document.querySelector('.cat.active')?.dataset.c||'الكل',s.value);
 document.querySelectorAll('.cat').forEach(b=>b.onclick=()=>{document.querySelectorAll('.cat').forEach(x=>x.classList.remove('active'));b.classList.add('active');renderProducts(b.dataset.c,s?.value||'')})});
