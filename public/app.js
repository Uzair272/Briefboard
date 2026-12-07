'use strict';

const $ = (s, r=document) => r.querySelector(s);
const out = $('#view'), dialog = $('#detail'), detail = $('#detail-body'), notice = $('#notice');
const names = {overview:'Overview', board:'Delivery board', insights:'Insights', intake:'Submit a brief',admin:'Admin',account:'My account'};
const authBox=$('#auth-view'), authScreen=$('#auth'), appShell=$('#app-shell');
let principal=null, csrfToken='', bootResult=null, manage=null, resultLink=null, credentials=null;
const isClient=()=>principal?.role==='client';
const isAdmin=()=>principal?.role==='admin';
const labelRole=r=>({client:'Client',staff:'Staff',admin:'Administrator'})[r]||r;
const escape = (x='') => String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const date = x => x ? new Date(x.length===10 ? x+'T00:00:00' : x).toLocaleDateString('en-GB',{day:'numeric',month:'short'}) : 'No due date';
const stageClass = s => ({'In progress':'progress',Planned:'planned',Review:'review',Delivered:'delivered'})[s]||'';
const flag = (text,c='') => `<span class="pill ${c}">${escape(text)}</span>`;
let data, active, returnFocus, noticeTimer;
let filterText='', filterStage='';

async function api(url, method='GET', payload) {
  const options = {method};
  if(payload!==undefined){
    options.headers={'Content-Type':'application/json'};
    if(csrfToken)options.headers['X-CSRF-Token']=csrfToken;
    options.body=JSON.stringify(payload);
  }
  const res=await fetch(url,options);
  const b=await res.json();
  if(!res.ok){
    if(res.status===401 && principal && !url.startsWith('/api/auth/')){
      principal=null;csrfToken='';data=null;manage=null;resultLink=null;credentials=null;
      if(dialog.open)dialog.close();
      renderAuth({setupRequired:false},'Your session ended. Sign in again.');
    }
    throw new Error(b.error||'The request failed.');
  }
  return b;
}
function toast(text){
  notice.hidden=false;
  notice.textContent=text;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{notice.hidden=true},3800);
}
function getView(){
  const view=location.hash.slice(1);
  if(view==='admin'&&!isAdmin())return 'overview';
  if(isClient()&&['board','insights'].includes(view))return 'overview';
  return Object.hasOwn(names,view)?view:'overview';
}
function options(values, selected=''){
  return values.map(x=>`<option value="${escape(x)}"${x===selected?' selected':''}>${escape(x)}</option>`).join('');
}
function dueText(b){ return b.due ? `Due ${date(b.due)}` : 'No due date'; }
function isLate(b){return b.stage!=='Delivered' && b.due && b.due<data.metrics.today}
function heading(kicker,title,text,aside=''){
  return `<div class="page-head"><div><p class="kicker"><span class="kicker-dot"></span>${kicker}</p><h1>${title}</h1><p class="lede">${text}</p></div>${aside}</div>`;
}
function metric(label,value,subtitle,style=''){
  return `<article class="card metric ${style}"><span class="metric-label">${label}</span><strong>${value}</strong><small>${subtitle}</small></article>`;
}
function metricTiles(){
  const m=data.metrics;
  const pct=m.withDue===0?'—':Math.round(m.onTime/m.withDue*100)+'%';
  return `<div class="metric-grid">${metric('Open briefs',m.open,'Not yet delivered')}${metric('Overdue',m.overdue,'Open and past due',m.overdue?'danger':'')}${metric('Delivered',m.completed,'Last 14 UTC days','emphasis')}${metric('On time',pct,m.withDue?`${m.onTime} of ${m.withDue} due-dated deliveries`:'No due-dated deliveries')}</div>`;
}
function chart(){
  const m=data.metrics, max=Math.max(1,...m.trend.map(x=>x.count));
  const rects=m.trend.map((d,i)=>{
    const height=d.count/max*78;
    return `<rect x="${i*20+5}" y="${88-height}" width="13" height="${height||2}" rx="2" fill="${height?'#c6f4a1':'#78968a'}"><title>${escape(date(d.day))}: ${d.count} delivered</title></rect>`;
  }).join('');
  return `<section class="card pulse"><div class="card-head"><div><h2>Delivery pulse</h2><p>Completed briefs per day</p></div></div><p class="big-stat">${m.completed}</p><small>delivered in the last 14 days</small><svg class="trend" viewBox="0 0 280 92" role="img" aria-labelledby="trend-title trend-desc"><title id="trend-title">Fourteen-day delivery chart</title><desc id="trend-desc">${m.trend.map(x=>`${date(x.day)}: ${x.count}`).join(', ')}</desc>${rects}<path d="M0 90h280" stroke="#a9c2ad"/></svg><div class="chart-axis"><span>${date(m.start)}</span><span>${date(m.today)}</span></div><p class="notice-line"><strong>${m.median===null?'No data':m.median+' days'}</strong> median from submission to delivery</p></section>`;
}
function categoryCard(){
  const counts=data.metrics.byCategory, max=Math.max(1,...counts.map(x=>x.count));
  return `<section class="card"><div class="card-head"><div><h2>Work by category</h2><p>Open briefs only</p></div></div><ul class="breakdown">${counts.map(x=>`<li><span>${escape(x.label)}</span><progress aria-label="${escape(x.label)}: ${x.count} open" value="${x.count}" max="${max}"></progress><strong>${x.count}</strong></li>`).join('')}</ul></section>`;
}
function renderBriefList(){
  const target=$('#brief-list');
  if(!target) return;
  const query=filterText.trim().toLowerCase();
  const found=data.briefs.filter(b=>(!filterStage||filterStage===b.stage)&&(!query||`${b.title} ${b.client} ${b.category}`.toLowerCase().includes(query)));
  const ordered=[...found].sort((a,b) => Number(a.stage==='Delivered')-Number(b.stage==='Delivered'));
  $('#result-count').textContent=`${found.length} ${found.length===1?'brief':'briefs'}`;
  target.innerHTML=ordered.length?ordered.map(b=>`<li><button type="button" data-brief="${escape(b.id)}"><span><strong>${escape(b.title)}</strong><small>${escape(b.client)} · ${escape(b.category)} · <span class="${isLate(b)?'warning':''}">${escape(dueText(b))}</span></small></span>${flag(b.stage,stageClass(b.stage))}</button></li>`).join(''):'<li class="empty">No briefs match these filters.</li>';
}
function overview(){
  if(isClient()){
    out.innerHTML=heading('Client portal','Your briefs','Submit a request, check its delivery status, or ask a question in the brief.')+`<section class="card"><div class="card-head"><div><h2>Your requests</h2><p id="result-count"></p></div><a class="button primary" href="#intake">Submit a brief</a></div><div class="filters"><label>Search <input id="search" value="${escape(filterText)}" placeholder="Search briefs"></label><label>Stage <select id="stage-filter"><option value="">All stages</option>${options(data.stages,filterStage)}</select></label></div><ul id="brief-list" class="brief-list"></ul></section>`;
    return renderBriefList();
  }
  out.innerHTML=heading('Agency operations','Delivery overview','See what came in, where it’s blocked, and what actually shipped.',`<span class="date">Workspace snapshot · ${date(data.metrics.today)}</span>`)+metricTiles()+`<div class="split"><section class="card"><div class="card-head"><div><h2>Brief queue</h2><p id="result-count" aria-live="polite"></p></div><a class="button subtle" href="#board">Open board</a></div><div class="filters"><label><span class="sr-only">Search briefs</span><input id="search" type="search" placeholder="Search title, client or category" value="${escape(filterText)}"></label><label><span class="sr-only">Filter by stage</span><select id="stage-filter"><option value="">All stages</option>${options(data.stages,filterStage)}</select></label></div><ul id="brief-list" class="brief-list"></ul></section><div class="side-stack">${chart()}${categoryCard()}</div></div>`;
  renderBriefList();
}
function board(){
  out.innerHTML=heading('Workflow','Delivery board','Open a brief to move it through the workflow, edit the outcome, or run its release checks.')+
    `<div class="board">${data.stages.map(stage=>{
      const list=data.briefs.filter(b=>b.stage===stage);
      return `<section class="lane"><div class="lane-head"><h2>${escape(stage)}</h2>${flag(list.length,stageClass(stage))}</div>${list.map(b=>`<button class="brief-card" type="button" data-brief="${escape(b.id)}"><strong>${escape(b.title)}</strong><small>${escape(b.client)} · ${escape(b.category)}</small><small class="${isLate(b)?'warning':''}">${escape(dueText(b))}</small>${b.priority==='High'?flag('High priority','urgent'):''}</button>`).join('')||'<p class="empty">No briefs yet.</p>'}</section>`;
    }).join('')}</div>`;
}
function insights(){
  out.innerHTML=heading('Operations analytics','Delivery insights','These numbers are calculated from workspace records, not site traffic or revenue.', '<a class="button" href="/api/export.csv">Download CSV</a>')+metricTiles()+`<div class="split"><div class="side-stack">${chart()}${categoryCard()}</div><section class="card"><h2>How to read this</h2><div class="definitions"><p><strong>Overdue:</strong> open briefs whose stated due date is before today (UTC).</p><p><strong>On time:</strong> deliveries in the last 14 days with a stated due date, completed on or before that date. Undated deliveries don’t count in the denominator.</p><p><strong>Median cycle time:</strong> middle elapsed time from submission to delivery across that same window. No delivery means no median.</p><p><strong>Reopened work:</strong> leaves the delivered totals until it is delivered again. The earlier delivery remains in its activity history.</p></div></section></div>`;
}
function fields(b={}, edit=false){
  return `<div class="form-grid"><label>Brief title<input name="title" minlength="4" maxlength="90" value="${escape(b.title)}" placeholder="e.g. Build a bilingual landing page" required></label><label>Client or team<input name="client" minlength="2" maxlength="45" value="${escape(b.client)}" placeholder="e.g. Northline Studio" required></label>${edit?'':`<label>Category<select name="category">${options(data.categories,b.category)}</select></label>`}${isClient()?'':`<label>Priority<select name="priority">${options(data.priorities,b.priority || 'Normal')}</select></label>`}<label>Due date <span class="form-hint">Optional</span><input name="due" type="date" value="${escape(b.due)}"></label><label class="wide">What should change?<textarea name="outcome" minlength="12" maxlength="360" placeholder="Describe the outcome a teammate should be able to check." required>${escape(b.outcome)}</textarea></label></div>`;
}
function intake(){
  out.innerHTML=heading('Client workflow','Submit a brief','Describe the outcome, rather than a solution. New requests arrive in the Inbox lane.')+`<section class="card form-wrap"><div class="card-head"><div><h2>Request details</h2><p>Use fictional data in this portfolio workspace.</p></div></div><form id="intake-form">${fields()}<p class="error" role="alert" hidden></p><div class="form-actions"><button class="button primary" type="submit">Add to inbox</button><a class="button" href="#overview">Cancel</a></div></form></section>`;
}
function render(){
  if(!principal)return;
  authScreen.hidden=true;appShell.hidden=false;
  const view=getView();
  $('#who').textContent=principal.name;
  $('#who-role').textContent=labelRole(principal.role);
  $('a[data-view="admin"]').hidden=!isAdmin();
  $('a[data-view="board"]').hidden=isClient();
  $('a[data-view="insights"]').hidden=isClient();
  $('#crumb').textContent=names[view];
  for(const a of document.querySelectorAll('a[data-view]')){
    if(a.dataset.view===view)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
  }
  if(!data)return;
  ({overview,board,insights,intake,admin:adminView,account:accountView})[view]();
}

function showDetail(b){
  active=b;
  const i=data.stages.indexOf(b.stage), previous=data.stages[i-1], next=data.stages[i+1];
  const canCheck=b.stage==='Review' && !isClient();
  detail.innerHTML=`<h2 id="detail-title">${escape(b.title)}</h2><div class="detail-meta">${flag(b.stage,stageClass(b.stage))}${flag(b.priority+' priority',b.priority==='High'?'urgent':'')}<small>${escape(b.client)} · ${escape(b.category)} · ${escape(dueText(b))}</small></div><p class="detail-outcome">${escape(b.outcome)}</p>
    ${isClient()?'':`<section class="detail-section" aria-label="Release checklist"><h3>Release checklist</h3><p class="muted"><small>${canCheck?'Complete the checks before moving to Delivered.':'Checks are editable in Review.'}</small></p><ul class="checklist">${data.checks[b.category].map((c,j)=>`<li><label><input type="checkbox" data-check="${j}"${b.checks[j]?' checked':''}${canCheck?'':' disabled'}> ${escape(c)}</label></li>`).join('')}</ul></section>
    <div class="detail-actions">${previous?`<button class="button" data-move="${escape(previous)}" type="button">${b.stage==='Delivered'?'Reopen to Review':'Back to '+escape(previous)}</button>`:''}${next?`<button class="button primary" data-move="${escape(next)}" type="button">Move to ${escape(next)}</button>`:''}</div>
    `}<p class="error" role="alert" hidden></p>
    ${b.stage==='Delivered'||isClient()?'':`<details class="detail-section"><summary>Edit brief</summary><form id="edit-form" class="edit-form">${fields(b,true)}<div class="form-actions"><button class="button" type="submit">Save changes</button></div></form></details>`}
    <section class="detail-section" aria-label="Messages"><h3>Messages</h3>
      <ul class="messages">${b.comments?.length?b.comments.map(c=>`<li><strong>${escape(c.author)}</strong> ${flag(c.audience==='internal'?'Staff only':'Shared')}<p>${escape(c.message)}</p></li>`).join(''):'<li class="empty">No messages yet.</li>'}</ul>
      <form id="comment-form"><label>Write a message<textarea maxlength="800" minlength="2" name="message" required></textarea></label>
        ${isClient()?'':`<label>Who can read it?<select name="audience"><option value="shared">Shared with the client</option><option value="internal">Staff only</option></select></label>`}
        <button class="button subtle" type="submit">Post message</button>
      </form>
    </section>
    <details class="detail-section"><summary>Activity history</summary><ol class="activity-list">${b.events.map(e=>`<li><time datetime="${escape(e.at)}">${escape(date(e.at))}</time> · ${escape(e.label)}</li>`).join('')}</ol></details>`;
}
function showError(container,e){
  const n=$('.error',container);
  if(n){n.textContent=e.message;n.hidden=false;}
}
async function openBrief(id, from){
  try{
    const b=await api('/api/briefs/'+encodeURIComponent(id));
    returnFocus=from;
    showDetail(b);
    if(!dialog.open) dialog.showModal();
  }catch(e){toast(e.message);}
}
let busy=false;
async function mutate(payload, focusSelector){
  if(busy||!active)return;
  const id=active.id;
  busy=true;
  const controls=[...detail.querySelectorAll('button,input,textarea,select')];
  const enabled=controls.filter(el=>!el.disabled);
  for(const el of enabled)el.disabled=true;
  try{
    const changed=await api('/api/briefs/'+encodeURIComponent(id),'PATCH',{...payload,version:active.version});
    data=await api('/api/workspace');
    render();
    if(dialog.open){
      showDetail(changed);
      const focus = focusSelector && $(focusSelector,detail);
      if(focus && !focus.disabled)focus.focus();
      else if(payload.kind==='move') $('#close').focus();
    }
    toast(payload.kind==='move'?'Stage updated.':payload.kind==='check'?'Release check saved.':'Brief updated.');
  }catch(e){
    showError(detail,e);
    if(payload.kind==='check'){
      const input=$(`[data-check="${payload.index}"]`,detail);
      if(input)input.checked=active.checks[payload.index];
    }
  }finally{busy=false;for(const el of enabled)if(el.isConnected)el.disabled=false;}
}

$('#new').addEventListener('click',()=>{if(getView()!=='intake')location.hash='intake'; else $('#intake-form input')?.focus();});
$('#close').addEventListener('click',()=>dialog.close());
dialog.addEventListener('close',()=>{active=null;if(returnFocus?.isConnected)returnFocus.focus();else $('#workspace').focus();});
window.addEventListener('hashchange',async()=>{
  if(dialog.open)dialog.close();
  if(!principal){renderAuth(bootResult||{setupRequired:false});return;}
  resultLink=null;credentials=null;
  if(principal.mustChangePassword)return renderPasswordGate();
  if(getView()==='admin')manage=null;
  render();$('#workspace').focus();
});
out.addEventListener('click',e=>{const b=e.target.closest('button[data-brief]');if(b)openBrief(b.dataset.brief,b);if(e.target.closest('#retry'))start();});
out.addEventListener('input',e=>{if(e.target.id==='search'){filterText=e.target.value;renderBriefList();}});
out.addEventListener('change',e=>{if(e.target.id==='stage-filter'){filterStage=e.target.value;renderBriefList();}});
out.addEventListener('submit',async e=>{
  if(e.target.id!=='intake-form')return;
  e.preventDefault();
  const form=e.target, button=$('button[type=submit]',form);
  if(button.disabled)return;
  button.disabled=true;
  try{
    const b=await api('/api/briefs','POST',Object.fromEntries(new FormData(form)));
    data=await api('/api/workspace');
    filterText='';filterStage='';
    form.reset(); location.hash='overview';
    if(getView()==='overview')render();
    toast('Added to the inbox: '+b.title);
  }catch(err){showError(form,err);}
  finally{button.disabled=false;}
});
detail.addEventListener('click',e=>{const b=e.target.closest('button[data-move]');if(b)mutate({kind:'move',stage:b.dataset.move});});
detail.addEventListener('change',e=>{if(e.target.matches('[data-check]'))mutate({kind:'check',index:Number(e.target.dataset.check),done:e.target.checked},`[data-check="${e.target.dataset.check}"]`);});
detail.addEventListener('submit',async e=>{
  if(e.target.id==='edit-form'){e.preventDefault();mutate({...Object.fromEntries(new FormData(e.target)),kind:'edit'});}
  if(e.target.id==='comment-form'){
    e.preventDefault();
    const form=e.target, button=$('button[type=submit]',form);
    if(button.disabled||!active)return;
    const b=Object.fromEntries(new FormData(form));
    button.disabled=true;
    try{
      const changed=await api('/api/briefs/'+encodeURIComponent(active.id)+'/comments','POST',{audience:'shared',...b});
      if(dialog.open){showDetail(changed);$('#comment-form textarea',detail)?.focus();}
      toast('Message posted.');
    }catch(error){showError(detail,error);}
    finally{button.disabled=false;}
  }
});

function authFields(mode,ticket){
  const login=mode==='login', reset=mode==='reset';
  return `${(!login&&!reset)?'<label>Your name<input name="name" autocomplete="name" minlength="2" maxlength="60" required></label>':''}
    ${ticket?`<p class="auth-email"><strong>${escape(ticket.email)}</strong> ${ticket.role?flag(labelRole(ticket.role)):''}</p>`:'<label>Email address<input name="email" type="email" autocomplete="username" maxlength="254" required></label>'}
    <label>${reset?'New password':'Password'}<input name="password" type="password" autocomplete="${login?'current-password':'new-password'}" ${login?'':'minlength="12"'} maxlength="256" required></label>
    ${login?'':'<p class="form-hint">Use at least 12 characters. A unique passphrase works well.</p>'}`;
}
let authRender=0;
function renderAuth(state, error=''){
  bootResult=state; authScreen.hidden=false;appShell.hidden=true;
  const round=++authRender;
  const special=location.hash.match(/^#(invite|reset)\/([A-Za-z0-9_-]{43})$/);
  const title={login:'Sign in',setup:'Create your admin account',invite:'Accept invitation',reset:'Reset your password'};
  const description={login:'Enter the email and password for this workspace.',setup:'There’s no default password. This first account administers the workspace.',invite:'Set your name and password to join this workspace.',reset:'Choose a new password. This will sign out existing sessions.'};
  const mode=special?.[1]||(state.setupRequired?'setup':'login');
  const paint=(ticket=null)=>{
    if(round!==authRender)return;
    authBox.innerHTML=`<p class="kicker">Account access</p><h2>${title[mode]}</h2><p class="muted">${description[mode]}</p>
      <form id="auth-form" data-mode="${mode}">${authFields(mode,ticket)}
      <p class="error" role="alert" hidden></p><button class="button primary" type="submit">${title[mode]}</button></form>
      ${mode==='login'?'<p class="help-note">Forgot your password? Ask a workspace admin for a one-time reset link.</p>':''}
      ${special?'<p class="help-note"><a href="#sign-in">Back to sign-in</a></p>':''}`;
    if(error)showError(authBox,new Error(error));
  };
  if(special){
    authBox.innerHTML='<h2>Checking the access link…</h2>';
    api('/api/auth/ticket','POST',{purpose:mode,token:special[2]}).then(paint).catch(e=>{
      if(round!==authRender)return;
      authBox.innerHTML='<h2>Access link unavailable</h2><p class="error" role="alert"></p><p><a href="#sign-in">Back to sign-in</a></p>';
      showError(authBox,e);
    });
  }else paint();
}
async function setSession(s, navigate=false){
  principal=s.user;csrfToken=s.csrf||'';bootResult=s;manage=null;resultLink=null;credentials=null;
  filterText='';filterStage='';
  if(!principal){data=null;renderAuth(s);return;}
  if(navigate)history.replaceState(null,'','#overview');
  if(principal.mustChangePassword){data=null;renderPasswordGate();return;}
  data=await api('/api/workspace');
  render();
}
function renderPasswordGate(){
  ++authRender;
  authScreen.hidden=false;
  appShell.hidden=true;
  authBox.innerHTML=`<p class="kicker">First sign-in</p><h2>Choose your own password</h2><p class="muted">Signed in as ${escape(principal.email)}. Replace your temporary password to open the workspace.</p>
    <form id="first-password-form">
      <label>Temporary password<input name="currentPassword" type="password" maxlength="256" autocomplete="current-password" required></label>
      <label>New password<input name="password" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label>
      <p class="form-hint">Use at least 12 characters. Choose a password only you know.</p>
      <p class="error" role="alert" hidden></p>
      <div class="form-actions"><button class="button primary" type="submit">Save and continue</button><button class="button" type="button" id="gate-logout">Sign out</button></div>
    </form>`;
  $('input',authBox)?.focus();
}
authBox.addEventListener('submit',async e=>{
  if(!['auth-form','first-password-form'].includes(e.target.id))return;
  e.preventDefault();
  const form=e.target, mode=form.dataset.mode, button=$('button[type=submit]',form);
  if(button.disabled)return;
  button.disabled=true;
  try{
    const b=Object.fromEntries(new FormData(form));
    if(['invite','reset'].includes(mode))b.token=location.hash.split('/')[1];
    const action=form.id==='first-password-form'?'change-password':{login:'login',setup:'setup',invite:'accept-invite',reset:'reset'}[mode];
    const s=await api('/api/auth/'+action,'POST',b);
    await setSession(s,true);
  }catch(err){showError(form,err);}
  finally{button.disabled=false;}
});
async function signOut(){
  try{
    await api('/api/auth/logout','POST',{});
    if(dialog.open)dialog.close();
    history.replaceState(null,'','#sign-in');
    await setSession({user:null,setupRequired:false});
  }catch(e){toast(e.message);}
}
$('#logout').addEventListener('click',signOut);
authBox.addEventListener('click',e=>{if(e.target.closest('#gate-logout'))signOut();});

function accountView(){
  out.innerHTML=heading('Workspace settings','My account','Manage your password for this workspace.')+
    `<section class="card form-wrap"><div class="card-head"><div><h2>${escape(principal.name)}</h2><p>${escape(principal.email)} · ${escape(labelRole(principal.role))}</p></div></div>
    <form id="password-form" class="vertical-form">
    <label>Current password<input name="currentPassword" type="password" autocomplete="current-password" maxlength="256" required></label>
    <label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
    <p class="form-hint">At least 12 characters. Other sessions will be signed out.</p>
    <p class="error" role="alert" hidden></p><button class="button primary" type="submit">Change password</button>
    </form></section>`;
}
const resetDate=x=>new Date(x).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
function adminView(){
  if(!isAdmin())return;
  if(!manage){
    out.innerHTML=heading('Workspace settings','Administration','Create accounts, manage who can sign in, and review account changes.')+'<section class="card">Loading directory…<p class="error" role="alert" hidden></p></section>';
    api('/api/admin/directory').then(x=>{ if(isAdmin()&&getView()==='admin'){manage=x;adminView();} }).catch(e=>showError(out,e));
    return;
  }
  out.innerHTML=heading('Workspace settings','Administration','Create accounts, manage who can sign in, and review account changes.')+
    `<div class="split admin-split">
      <section class="card"><div class="card-head"><div><h2>People</h2><p>Admins manage access. Staff run delivery. Clients see only their own briefs.</p></div></div>
      <ul class="people-list">${manage.users.map(u=>`<li><div><strong>${escape(u.name)}</strong><small>${escape(u.email)}</small></div><div class="people-actions">${flag(labelRole(u.role))}${!u.active?flag('Disabled','urgent'):u.mustChangePassword?flag('Password change pending'):''}
      ${u.id===principal.id?'<small>Current account</small>':`<button class="button" type="button" data-admin-action="active" data-user="${escape(u.id)}" data-new-active="${!u.active}">${u.active?'Disable':'Enable'}</button>${u.active?`<button class="button" type="button" data-admin-action="reset" data-user="${escape(u.id)}">Reset password</button>`:''}<details class="role-edit"><summary>Change role</summary><form class="role-form" data-user="${escape(u.id)}"><label>New role<select name="role">${options(['staff','client','admin'],u.role)}</select></label><button class="button" type="submit">Save role</button><p class="error" role="alert" hidden></p></form></details>`}</div></li>`).join('')}</ul><p class="error" role="alert" hidden></p></section>
      <div class="side-stack"><section class="card"><div class="card-head"><div><h2>Create account</h2><p>Choose an existing role. The person signs in with their email and a temporary password. No invitation link.</p></div></div>
        <form id="create-user-form" class="vertical-form">
          <label>Full name<input name="name" minlength="2" maxlength="60" required></label>
          <label>Email address<input name="email" type="email" maxlength="254" required></label>
          <label>Role<select name="role" required><option value="" selected disabled>Choose a role</option><option value="client">Client</option><option value="staff">Staff</option><option value="admin">Administrator</option></select></label>
          <label>Temporary password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label>
          <button class="button" type="button" id="generate-password">Generate password</button>
          <p class="form-hint">Use at least 12 characters. The user must change it at first sign-in.</p>
          <p class="error" role="alert" hidden></p><button class="button primary" type="submit">Create account</button></form></section>
        ${credentials?`<section class="card ticket-card" aria-label="New account credentials"><h2>Account created</h2><p>${escape(credentials.name)} · ${escape(labelRole(credentials.role))}</p><p><strong>Email:</strong> ${escape(credentials.email)}</p><label>Temporary password<input id="temporary-password" type="password" readonly value="${escape(credentials.password)}"></label><div class="form-actions"><button type="button" class="button" id="show-password">Show password</button><button type="button" class="button" id="copy-password">Copy password</button><button type="button" class="button" id="clear-credentials">Done</button></div><p class="form-hint">Share privately. This password isn’t shown again after you leave this screen.</p></section>`:''}
        ${resultLink?`<section class="card ticket-card" aria-label="New access link"><h2>${resultLink.purpose==='invite'?'Invitation link':'Password reset link'}</h2><p>${escape(resultLink.email)} · expires ${escape(resetDate(resultLink.expires))}</p><label>One-time link<input id="access-link" readonly value="${escape(resultLink.url)}"></label><button class="button" type="button" id="copy-link">Copy link</button><p class="form-hint">Share privately. This local URL works in another browser profile on this computer.</p></section>`:''}</div></div>
      <div class="split admin-split lower-admin">${manage.invites.length?`<section class="card"><div class="card-head"><div><h2>Previous invitations</h2><p>These existing links can still be accepted or revoked.</p></div></div><ul class="people-list">
      ${manage.invites.length?manage.invites.map(t=>`<li><div><strong>${escape(t.email)}</strong><small>${escape(labelRole(t.role))} · expires ${escape(resetDate(t.expires))}</small></div><button class="button" type="button" data-admin-action="revoke" data-user="${escape(t.id)}">Revoke</button></li>`).join(''):'<li class="empty">No pending invitations.</li>'}</ul><p class="error" role="alert" hidden></p></section>`:''}
      <section class="card"><div class="card-head"><div><h2>Account activity</h2><p>Recent administration changes.</p></div></div><ol class="activity-list">${manage.audit.map(a=>`<li><time>${escape(resetDate(a.at))}</time> · ${escape(a.actor)} · ${escape(a.label)} · ${escape(a.target)}</li>`).join('')}</ol></section></div>`;
}
function linkFor(result){
  return {...result,url:`${location.origin}${location.pathname}#${result.purpose}/${result.token}`};
}
async function refreshAdmin(){
  const who=principal;
  const updated=await api('/api/admin/directory');
  if(principal!==who||getView()!=='admin')return;
  const focus=document.activeElement?.id;
  manage=updated;adminView();
  if(focus)document.getElementById(focus)?.focus();

}
out.addEventListener('submit',async e=>{
  if(!['create-user-form','password-form'].includes(e.target.id)&&!e.target.matches('.role-form'))return;
  e.preventDefault();
  const form=e.target, button=$('button[type=submit]',form);
  if(button.disabled)return;
  button.disabled=true;
  try{
    const body=Object.fromEntries(new FormData(form));
    if(form.matches('.role-form')){
      await api('/api/admin/users/'+encodeURIComponent(form.dataset.user)+'/role','POST',body);
      await refreshAdmin();
      toast('Role saved. Previous sessions were signed out.');
    }else if(form.id==='create-user-form'){
      const creator=principal;
      const created=await api('/api/admin/users','POST',body);
      form.reset();
      if(form.isConnected&&principal===creator&&getView()==='admin'){
        credentials={...created,password:body.password};
        resultLink=null;
        manage.users.push(created);
        adminView();
        $('#show-password')?.focus();
        await refreshAdmin();
      }
      toast('Account created. The user can sign in with these credentials.');
    }else{
      const changed=await api('/api/auth/change-password','POST',body);
      await setSession(changed);
      toast('Password updated.');
    }
  }catch(err){showError(form,err);}
  finally{button.disabled=false;}
});
out.addEventListener('click',async e=>{
  if(e.target.closest('#generate-password')){
    $('input[name="password"]',e.target.closest('form')).value=
      Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,'0')).join('');
    toast('Temporary password generated.');
    return;
  }
  if(e.target.closest('#show-password')){
    const input=$('#temporary-password'), button=$('#show-password');
    input.type=input.type==='password'?'text':'password';
    button.textContent=input.type==='password'?'Show password':'Hide password';
    return;
  }
  if(e.target.closest('#copy-password')){
    const input=$('#temporary-password');
    try{await navigator.clipboard.writeText(input.value);toast('Temporary password copied.');}
    catch{input.type='text';$('#show-password').textContent='Hide password';input.select();toast('Password selected. Press Ctrl+C to copy.');}
    return;
  }
  if(e.target.closest('#clear-credentials')){
    credentials=null;adminView();$('#create-user-form input')?.focus();return;
  }
  if(e.target.closest('#copy-link')){
    const input=$('#access-link');
    try{await navigator.clipboard.writeText(input.value);toast('Link copied.');}
    catch{input.select();toast('Link selected. Press Ctrl+C to copy.');}
  }
  const b=e.target.closest('button[data-admin-action]');
  if(!b||b.disabled)return;
  b.disabled=true;
  const section=b.closest('section'),id=encodeURIComponent(b.dataset.user),action=b.dataset.adminAction;
  try{
    const target=action==='revoke'?'/api/admin/invitations/':'/api/admin/users/';
    const result=await api(target+id+'/'+action,'POST',action==='active'?{active:b.dataset.newActive==='true'}:{});
    if(action==='reset')resultLink=linkFor(result);
    else if(action==='revoke')resultLink=null;
    await refreshAdmin();
    if(action==='reset')$('#access-link')?.focus();
    toast(action==='reset'?'Password reset link created.':action==='revoke'?'Invitation revoked.':'Account status saved.');
  }catch(err){showError(section,err);}
  finally{b.disabled=false;}
});
async function start(){
  try { await setSession(await api('/api/auth/session')); }
  catch(e){
    authScreen.hidden=false;appShell.hidden=true;
    authBox.innerHTML='<h2>Could not load Briefboard</h2><p class="error" role="alert"></p><button class="button" id="retry-auth" type="button">Try again</button>';
    showError(authBox,e);
  }
}
authBox.addEventListener('click',e=>{if(e.target.closest('#retry-auth'))start();});
start();
