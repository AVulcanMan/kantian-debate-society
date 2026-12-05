// Browser-only prep. No accounts, model calls or server writes on this path.
const $ = selector => document.querySelector(selector);
const key = 'kds-prep-v1';
let activeId = null;
const read = () => { try { const a=JSON.parse(localStorage.getItem(key)||'[]'); return Array.isArray(a)?a.filter(x=>x&&typeof x.notes==='string'&&typeof x.motion==='string').slice(0,30):[]; } catch { return []; } };
const status = text => { $('#generation-output').textContent=text; };
function open(note) {
 activeId=note.id; $('#theme').value=note.motion; $('#kind').value=note.kind;
 $('#prep-notes').value=note.notes; $('#prep-workspace').hidden=false;
 $('#prep-prompt').textContent='Build both sides. Mark the decisive clash.';
}
function history() {
 const target=$('#history-list'); target.replaceChildren();
 const notes=read();
 if(!notes.length) { target.textContent='No saved prep.'; return; }
 for(const note of notes) {
  const card=document.createElement('article'); card.className='card';
  const heading=document.createElement('h3'); heading.textContent=note.motion.slice(0,140);
  const date=document.createElement('p'); date.textContent=new Date(note.updated).toLocaleString();
  const button=document.createElement('button'); button.className='button secondary'; button.textContent='Continue prep';
  button.onclick=()=>{ open(note); $('#prep-notes').focus(); status('Loaded saved notes.'); };
  const remove=document.createElement('button'); remove.className='button quiet'; remove.textContent='Delete';
  remove.onclick=()=>{ if(!confirm('Delete this saved worksheet from this browser?'))return; try { localStorage.setItem(key,JSON.stringify(read().filter(x=>x.id!==note.id)));history();status('Saved worksheet deleted.'); }catch{status('Storage is unavailable.');} };
  card.append(heading,date,button,remove);target.append(card);
 }
}
$('#generation-form').addEventListener('submit',event=>{
 event.preventDefault();
 if($('#prep-notes').value.trim()&&!confirm('Open a new worksheet? Save or download your current notes first.'))return;
 const motion=$('#theme').value.trim(); if(!motion)return;
 const minutes=Math.max(1,Math.min(60,Number($('#count').value)||15));
 const kind=$('#kind').value;
 const extra=kind==='ld_framework'?'Value / criterion and why it resolves the clash':kind==='pf_brief'?'Comparative weighing and what must survive into final focus':kind==='bill'?'Legislative mechanism, implementation, and enforcement':kind==='resolution'?'Plan mechanism, solvency, and strongest negative strategy':'Actor, mechanism, and burdens under this motion';
 open({id:crypto.randomUUID(),motion,kind,notes:`MOTION\n${motion}\n\nPREP BUDGET: ${minutes} minutes\n\n1. DEFINE THE DISPUTE\n${extra}:\n\n2. AFFIRMATIVE / GOVERNMENT\nClaim:\nWarrant (how and why):\nImpact:\nBest supporting source + date + quotation context:\n\n3. NEGATIVE / OPPOSITION\nClaim:\nWarrant (how and why):\nImpact:\nBest supporting source + date + quotation context:\n\n4. THE HINGE\nWhich assumption would change the result?\nBest response to our strongest argument:\nOur answer to that response:\n\n5. CROSS-EXAMINATION\nQuestion that tests a necessary premise:\nFollow-up if they say yes:\nFollow-up if they say no:\n\n6. WEIGH AND COLLAPSE\nWhy our impact matters more (compare both worlds):\nWhat we can concede without losing:\nOne-sentence ballot story:\n\n7. VERIFY\nUnverified claims and sources to check before using this in a round:\n`});
 status('Worksheet ready.');$('#prep-notes').focus();
});
$('#prep-save').onclick=()=>{
 if(!activeId)return;
 const note={id:activeId,motion:$('#theme').value.slice(0,12000),kind:$('#kind').value,notes:$('#prep-notes').value.slice(0,30000),updated:new Date().toISOString()};
 try{localStorage.setItem(key,JSON.stringify([note,...read().filter(x=>x.id!==activeId)].slice(0,30)));history();status('Saved locally.');}catch{status('Storage unavailable. Download your notes.');}
};
$('#prep-export').onclick=()=>{const url=URL.createObjectURL(new Blob([$('#prep-notes').value],{type:'text/plain;charset=utf-8'})); const a=document.createElement('a');a.href=url;a.download='kantian-prep.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('#refresh-history').onclick=history;
history();
