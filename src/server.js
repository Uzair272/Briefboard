import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { makeStore } from './store.js';
import { accounts, limiter, readSessionCookie, same, sessionCookie } from './accounts.js';
import { asCsv, categories, checks, priorities, Problem, stages, summarize } from './workflow.js';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const assets = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html',['index.html','text/html; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']],
  ['/styles.css',['styles.css','text/css; charset=utf-8']],
  ['/mark.svg',['mark.svg','image/svg+xml']],
]);
const MAX_BODY=16_384;
const roleClient='client';
const demoUser={id:'local-test',role:'admin',name:'Local logic test'};
const clockDefault=()=>new Date();
function reply(res,code,body,type='application/json; charset=utf-8') {
  res.statusCode=code;
  res.setHeader('Content-Type',type);
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function requireLocalHost(req){
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host || '')) throw new Problem(403,'Use the local app address.');
}
function requireLocalWrite(req) {
  const { host, origin }=req.headers;
  requireLocalHost(req);
  if(origin && origin !== `http://${host}`) throw new Problem(403,'Write must originate from the local app.');
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')) throw new Problem(415,'Use application/json.');
}
async function requestJson(req) {
  if (Number(req.headers['content-length']||0)>MAX_BODY) { req.resume(); throw new Problem(413,'Request is too large.'); }
  const chunks=[];
  let size=0, huge=false;
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>MAX_BODY) huge=true;
    if (!huge) chunks.push(chunk);
  }
  if(huge) throw new Problem(413,'Request is too large.');
  let data;
  try { data=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Problem(400,'Request body is not valid JSON.'); }
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Problem(422,'A JSON object is required.');
  return data;
}

export function createApp({file=':memory:',clock=clockDefault,seed=true,testMode=false}={}) {
  const store=makeStore(file,{clock,seed});
  // testMode is used only by the original isolated workflow tests. The CLI
  // has no flag or environment variable to disable authentication.
  const users=testMode?null:accounts(file,clock);
  const checkPublic=limiter(clock,{count:24});
  const checkAccount=limiter(clock,{count:6});
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'");
    try {
      const url=new URL(req.url||'/', 'http://127.0.0.1');
      const p=url.pathname, method=req.method;
      if(method==='GET' && p==='/health') return reply(res,200,{status:'ok'});
      if(method==='GET' && assets.has(p)) {
        const [file,type]=assets.get(p);
        return reply(res,200,readFileSync(path.join(root,file)),type);
      }
      if(!p.startsWith('/api/'))return reply(res,404,{error:'Page not found.'});
      requireLocalHost(req);
      const raw=readSessionCookie(req.headers.cookie);
      let session=testMode?{user:demoUser,csrf:''}:users.session(raw);
      const client=()=>session.user.role===roleClient;
      const auth=()=>{
        if(!session)throw new Problem(401,'Sign in to continue.');
        if(session.user.mustChangePassword && !(method==='POST' && ['/api/auth/logout','/api/auth/change-password'].includes(p))){
          throw new Problem(403,'Change your temporary password to continue.');
        }
        return session;
      };
      const admin=()=>{if(auth().user.role!=='admin')throw new Problem(403,'Only administrators can manage accounts.');};
      const mutate=()=>{
        auth();requireLocalWrite(req);
        if(!testMode){session=users.session(raw);auth();}
        if(!testMode&&!same(req.headers['x-csrf-token'],session.csrf))throw new Problem(403,'Refresh the page and try again.');
      };
      const ownWrite=async()=>{
        mutate();
        const value=await requestJson(req);
        mutate();
        return value;
      };
      const publicWrite=()=>{
        requireLocalWrite(req);
        checkPublic(req.socket.remoteAddress || 'local');
        return requestJson(req);
      };
      const successfulSignIn=({user,csrf,raw:secret},status=200)=>{
        res.setHeader('Set-Cookie',sessionCookie(secret));
        return reply(res,status,{user,csrf,setupRequired:false});
      };
      if(!testMode && method==='GET' && p==='/api/auth/session'){
        return reply(res,200,session?{user:session.user,csrf:session.csrf,setupRequired:false}:{user:null,setupRequired:users.setupRequired()});
      }
      if(!testMode && method==='POST'){
        if(p==='/api/auth/setup')return successfulSignIn(await users.setup(await publicWrite()),201);
        if(p==='/api/auth/login'){
          const body=await publicWrite();
          const account=typeof body.email==='string'?body.email.trim().toLowerCase().slice(0,254):'';
          checkAccount((req.socket.remoteAddress||'local')+'|'+account);
          return successfulSignIn(await users.logIn(body));
        }
        if(p==='/api/auth/ticket'){
          const b=await publicWrite();
          return reply(res,200,users.inspect(b.token,b.purpose));
        }
        if(p==='/api/auth/accept-invite')return successfulSignIn(await users.redeem('invite',await publicWrite()),201);
        if(p==='/api/auth/reset')return successfulSignIn(await users.redeem('reset',await publicWrite()));
        if(p==='/api/auth/logout'){
          mutate();users.logout(raw);res.setHeader('Set-Cookie',sessionCookie(''));
          return reply(res,200,{ok:true});
        }
        if(p==='/api/auth/change-password'){
          const b=await ownWrite();
          checkAccount('change|'+session.user.id);
          return successfulSignIn(await users.changePassword({ ...session.user,sessionKey:session.sessionKey },b));
        }

      }
      if(!testMode && /^\/api\/admin(?:\/|$)/.test(p)){
        admin();
        if(method==='GET' && p==='/api/admin/directory')return reply(res,200,users.directory());
        if(method==='POST'){
          mutate();
          if(p==='/api/admin/users'){
            const b=await ownWrite();admin();
            checkPublic('provision|'+session.user.id);
            return reply(res,201,await users.provision(session,b));
          }
          const m=p.match(/^\/api\/admin\/(users|invitations)\/([a-z0-9-]{1,60})\/(reset|active|role|revoke)$/i);
          if(m){
            const [,type,id,action]=m;
            const body=await ownWrite();admin();
            if(type==='users'&&action==='reset')return reply(res,201,users.reset(session.user.id,id));
            if(type==='users'&&action==='active')return reply(res,200,users.setActive(session.user.id,id,body.active));
            if(type==='users'&&action==='role')return reply(res,200,users.setRole(session.user.id,id,body.role));
            if(type==='invitations'&&action==='revoke')return reply(res,200,users.cancelInvite(session.user.id,id));
          }
        }
        return reply(res,404,{error:'Admin route not found.'});
      }
      auth();
      const scope=()=>store.list(client()?session.user.id:undefined);
      const canSee=id=>{
        const b=store.get(id);
        if(client()&&b.owner!==session.user.id)throw new Problem(404,'Brief not found.');
        return b;
      };
      const safeBrief=b=>{
        const {owner,...data}=b;
        if(!client())return data;
        delete data.checks;
        if(data.events)data.events=data.events.filter(e=>e.label==='Brief submitted'||stages.some(s=>e.label.startsWith(s+' → ')));
        if(data.comments)data.comments=data.comments.filter(c=>c.audience==='shared');
        return data;
      };
      if(method==='GET' && p==='/api/workspace') {
        const briefs=scope();
        return reply(res,200,{briefs:briefs.map(safeBrief),metrics:summarize(briefs,clock()),stages,categories,priorities,checks:client()?{}:checks});
      }
      if(method==='GET' && p==='/api/export.csv') {
        if(client())throw new Problem(403,'Exports are available to staff and administrators.');
        const stage=url.searchParams.get('stage');
        if(stage && !stages.includes(stage)) throw new Problem(422,'Unknown stage filter.');
        const list=scope().filter(b=>!stage||b.stage===stage);
        res.setHeader('Content-Disposition','attachment; filename="briefboard.csv"');
        return reply(res,200,'\uFEFF'+asCsv(list),'text/csv; charset=utf-8');
      }
      if(method==='POST' && p==='/api/briefs') {
        const body=await ownWrite();
        if(client())body.priority='Normal';
        return reply(res,201,safeBrief(store.add(body,session.user.id)));
      }
      const match=p.match(/^\/api\/briefs\/([a-z0-9-]{1,60})(\/comments)?$/i);
      if(match){
        const [,id,suffix]=match;
        const b=canSee(id);
        if(method==='GET'&&!suffix)return reply(res,200,safeBrief(b));
        if(method==='POST'&&suffix){
          const body=await ownWrite();canSee(id);
          return reply(res,201,safeBrief(store.comment(id,session.user,body)));
        }
        if(method==='PATCH'&&!suffix){
          const body=await ownWrite();
          if(client())throw new Problem(403,'Only staff and administrators can change delivery states or release checks.');
          return reply(res,200,safeBrief(store.change(id,body)));
        }
      }
      return reply(res,404,{error:'Page not found.'});
    } catch (e) {
      if(e instanceof Problem) return reply(res,e.status,{error:e.message});
      console.error(e);
      return reply(res,500,{error:'Something went wrong.'});
    }
  });
  server.requestTimeout=20_000;
  server.headersTimeout=10_000;
  server.on('close',()=>{store.close();users?.close();});
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const file=path.resolve(process.env.BRIEFBOARD_DB || 'data/briefboard.sqlite');
  const portArg=process.argv.indexOf('--port');
  const port=Number(portArg>=0 ? process.argv[portArg+1] : process.env.PORT||8090);
  if(!Number.isInteger(port)||port<1||port>65_535) throw new Error('Port must be 1–65535.');
  mkdirSync(path.dirname(file),{recursive:true});
  const server=createApp({file,seed:process.env.BRIEFBOARD_SEED!=='0'});
  server.listen(port,'127.0.0.1',()=>console.log(`Briefboard at http://127.0.0.1:${server.address().port}`));
}
