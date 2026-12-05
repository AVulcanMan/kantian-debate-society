import { prepInput } from './prep-input.js';
const $=s=>document.querySelector(s);
const storageKey='kds-generated-v1';
const read=()=>{try{const v=JSON.parse(localStorage.getItem(storageKey)||'[]');return Array.isArray(v)?v.filter(x=>x&&typeof x.key==='string'&&x.result).slice(0,40):[];}catch{return [];}};
function recent(){const root=$('#gen-recent');root.replaceChildren();for(const item of read().slice(0,6)){const card=document.createElement('article');card.className='card';const p=document.createElement('p');p.textContent=item.theme;const b=document.createElement('button');b.className='button secondary';b.textContent='Reuse';b.onclick=()=>{$('#gen-output').textContent=JSON.stringify(item.result,null,2);$('#gen-theme').value=item.theme;$('#gen-kind').value=item.kind;$('#gen-quota').textContent='Reused locally.';};card.append(p,b);root.append(card);}}
$('#gen-form').addEventListener('submit',async event=>{
 event.preventDefault(); const button=$('#gen-form button');button.disabled=true;
 const kind=$('#gen-kind').value,theme=$('#gen-theme').value.trim(),count=$('#gen-count').value;
 const input=prepInput(kind,theme,count); const fresh=$('#gen-fresh').checked;
 const key=JSON.stringify({kind,input});const output=$('#gen-output');
 try{
  const hit=!fresh&&read().find(x=>x.key===key);
  if(hit){output.textContent=JSON.stringify(hit.result,null,2);$('#gen-quota').textContent='Reused locally.';return;}
  output.textContent='Checking saved results…';
  const endpoint=['motion','round_set'].includes(kind)?'/api/motions':'/api/generations';
  const r=await fetch(endpoint,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,input,fresh})});
  let data;try{data=await r.json();}catch{throw Error('Generation unavailable.');}
  if(!r.ok)throw Error(r.status===401?'Sign in with Cloudflare Access to generate.':data.error||`Generation unavailable (${r.status}).`);
  output.textContent=JSON.stringify(data.result,null,2);
  $('#gen-quota').textContent=data.cached?'Reused shared result.':'New result saved. Verify factual claims.';
  try{localStorage.setItem(storageKey,JSON.stringify([{key,kind,theme,result:data.result},...read().filter(x=>x.key!==key)].slice(0,40)));recent();}catch{$('#gen-quota').textContent+=' Browser storage is full; copy the result to keep a local copy.';}
 }catch(error){output.textContent=error.message;}finally{button.disabled=false;}
});
recent();
