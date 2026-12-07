import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Problem } from './workflow.js';

export const roles = ['admin', 'staff', 'client'];
const HOUR = 3_600_000;
const SESSION_MS = 24 * HOUR;
const key = (n=32) => randomBytes(n).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const compute = promisify(scrypt);
const limits = { N:32768, r:8, p:1, maxmem:64*1024*1024 };
const bogus = '00000000000000000000000000000000:' + '0'.repeat(64);
const tokenOk = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
export const same = (a,b) => typeof a==='string' && typeof b==='string' &&
  Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function emailValue(value) {
  const clean = typeof value==='string' ? value.trim().toLowerCase() : '';
  if (clean.length>254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(clean)) throw new Problem(422,'Enter a valid email address.');
  return clean;
}
function nameValue(value) {
  const clean=typeof value==='string'?value.trim():'';
  if(clean.length<2||clean.length>60)throw new Problem(422,'Name must be 2–60 characters.');
  return clean;
}
function passwordValue(value) {
  if(typeof value!=='string'||value.length<12||Buffer.byteLength(value)>256)throw new Problem(422,'Use a password of at least 12 characters and at most 256 bytes.');
  return value;
}
async function hashPassword(value) {
  const salt=randomBytes(16).toString('hex');
  return salt+':'+(await compute(passwordValue(value),Buffer.from(salt,'hex'),32,limits)).toString('hex');
}
async function verifyPassword(value, encoded) {
  const [hex,out]=encoded.split(':');
  if(typeof value!=='string'||Buffer.byteLength(value)>256)return false;
  const got=await compute(value,Buffer.from(hex,'hex'),32,limits);
  return timingSafeEqual(got,Buffer.from(out,'hex'));
}
export function readSessionCookie(header) {
  const part=(typeof header==='string'?header:'').split(';').map(s=>s.trim()).find(s=>s.startsWith('briefboard_session='));
  return part?.slice('briefboard_session='.length)||'';
}
export const sessionCookie = raw =>
  `briefboard_session=${raw}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${raw?SESSION_MS/1000:0}`;

export function limiter(clock, { count=6, windowMs=5*60_000, capacity=700 }={}) {
  const buckets=new Map();
  return k=>{
    const now=+clock();
    for(const [name,b] of buckets) if(b.until<=now)buckets.delete(name);
    let b=buckets.get(k);
    if(!b && buckets.size>=capacity)throw new Problem(429,'Too many requests. Try again in a few minutes.');
    if(!b){b={until:now+windowMs,n:0};buckets.set(k,b);}
    if(b.n>=count)throw new Problem(429,'Too many attempts. Try again in a few minutes.');
    b.n++;
  };
}
export function accounts(file, clock) {
  const db=new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS member(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK(role IN ('admin','staff','client')),
      active INTEGER NOT NULL DEFAULT 1, password_hash TEXT NOT NULL, added_at INTEGER NOT NULL,
      change_required INTEGER NOT NULL DEFAULT 0 CHECK(change_required IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS login_session(
      token TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES member(id) ON DELETE CASCADE,
      csrf TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_member ON login_session(uid);
    CREATE TABLE IF NOT EXISTS access_ticket(
      id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
      purpose TEXT NOT NULL CHECK(purpose IN ('invite','reset')),
      email TEXT NOT NULL, role TEXT, member_id TEXT REFERENCES member(id),
      expires INTEGER NOT NULL, consumed INTEGER
    );
    CREATE INDEX IF NOT EXISTS access_ticket_email ON access_ticket(email, purpose);
    CREATE TABLE IF NOT EXISTS account_audit(
      seq INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES member(id),
      label TEXT NOT NULL, target TEXT NOT NULL, at INTEGER NOT NULL
    );
  `);
  // Existing workspaces keep their users and passwords.
  if(!db.prepare('PRAGMA table_info(member)').all().some(c=>c.name==='change_required')){
    db.exec('ALTER TABLE member ADD COLUMN change_required INTEGER NOT NULL DEFAULT 0 CHECK(change_required IN (0,1))');
  }
  const now=()=>+clock();
  const byEmail=db.prepare('SELECT * FROM member WHERE email=?');
  const byId=db.prepare('SELECT * FROM member WHERE id=?');
  const createMember=db.prepare('INSERT INTO member(id,name,email,role,password_hash,added_at,change_required) VALUES (?,?,?,?,?,?,?)');
  const byTicket=db.prepare('SELECT * FROM access_ticket WHERE token=?');
  const revoke=db.prepare('UPDATE access_ticket SET consumed=? WHERE email=? AND purpose=? AND consumed IS NULL');
  const dropSessions=db.prepare('DELETE FROM login_session WHERE uid=?');
  const insertAudit=db.prepare('INSERT INTO account_audit(actor,label,target,at) VALUES (?,?,?,?)');
  const safe=x=>({id:x.id,name:x.name,email:x.email,role:x.role,active:!!x.active,mustChangePassword:!!x.change_required});
  const audit=(actor,label,target)=>insertAudit.run(actor,label,target,now());
  const setupRequired=()=>!db.prepare('SELECT 1 FROM member LIMIT 1').get();
  const txn=fn=>{
    db.exec('BEGIN IMMEDIATE');
    try{const r=fn();db.exec('COMMIT');return r;}
    catch(e){db.exec('ROLLBACK');throw e;}
  };
  function newSession(user) {
    const raw=key(), csrf=key();
    db.prepare('DELETE FROM login_session WHERE expires<=?').run(now());
    db.prepare('INSERT INTO login_session VALUES (?,?,?,?)').run(digest(raw),user.id,csrf,now()+SESSION_MS);
    return {user:safe(user),raw,csrf};
  }
  async function setup(body={}) {
    if(!setupRequired())throw new Problem(409,'Workspace setup is already complete.');
    const {email,name}={email:emailValue(body.email),name:nameValue(body.name)};
    const password=await hashPassword(body.password);
    return txn(()=>{
      if(!setupRequired())throw new Problem(409,'Workspace setup is already complete.');
      const id=randomUUID();
      createMember.run(id,name,email,'admin',password,now(),0);
      audit(id,'Created the initial administrator',email);
      return newSession(byId.get(id));
    });
  }
  async function logIn(body={}) {
    let email;
    try{email=emailValue(body.email);}catch{email='';}
    const user=byEmail.get(email);
    const ok=await verifyPassword(body.password,user?.password_hash||bogus);
    const current=user && byId.get(user.id);
    if(!ok||!current?.active||current.password_hash!==user.password_hash)throw new Problem(401,'Email or password is not correct.');
    return newSession(current);
  }
  const lookupSession=db.prepare(`SELECT m.*, s.csrf AS csrf, s.token AS session_key
    FROM login_session s JOIN member m ON m.id=s.uid
    WHERE s.token=? AND s.expires>? AND m.active=1`);
  function session(raw) {
    const row=tokenOk(raw)?lookupSession.get(digest(raw),now()):null;
    return row?{ user:safe(row), csrf:row.csrf, sessionKey:row.session_key }:null;
  }
  function logout(raw){ if(tokenOk(raw))db.prepare('DELETE FROM login_session WHERE token=?').run(digest(raw)); }
  function validTicket(raw,purpose) {
    const t=tokenOk(raw)?byTicket.get(digest(raw)):null;
    if(!t||t.purpose!==purpose||t.consumed!==null||t.expires<=now())throw new Problem(404,'This link is invalid, expired or already used.');
    return t;
  }
  function issue(actor, email, role, purpose, memberId=null) {
    const raw=key(), id=randomUUID(), expires=now()+(purpose==='invite'?48*HOUR:HOUR);
    revoke.run(now(),email,purpose);
    db.prepare('INSERT INTO access_ticket VALUES (?,?,?,?,?,?,?,NULL)').run(id,digest(raw),purpose,email,role,memberId,expires);
    audit(actor,purpose==='invite'?'Created invitation':'Created password reset',email);
    return { token:raw, expires, email, purpose };
  }
  async function provision(actor, body={}) {
    const email=emailValue(body.email), name=nameValue(body.name);
    if(!roles.includes(body.role))throw new Problem(422,'Choose Admin, Staff or Client.');
    if(byEmail.get(email))throw new Problem(409,'That email already has an account.');
    const password=await hashPassword(body.password);
    return txn(()=>{
      const caller=lookupSession.get(actor.sessionKey,now());
      if(!caller || caller.id!==actor.user.id || caller.role!=='admin' || caller.change_required){
        throw new Problem(403,'Only signed-in administrators can create accounts.');
      }
      if(byEmail.get(email))throw new Problem(409,'That email already has an account.');
      const id=randomUUID();
      createMember.run(id,name,email,body.role,password,now(),1);
      revoke.run(now(),email,'invite');
      audit(caller.id,'Created '+body.role+' account',email);
      return safe(byId.get(id));
    });
  }
  function reset(actor,id) {
    return txn(()=>{
      const m=byId.get(id);
      if(!m?.active)throw new Problem(404,'No active account with that ID.');
      return issue(actor,m.email,null,'reset',id);
    });
  }
  function inspect(raw,purpose) {
    const t=validTicket(raw,purpose);
    return {email:t.email,role:t.role,purpose};
  }
  async function redeem(purpose, body={}) {
    validTicket(body.token,purpose);
    const pass=await hashPassword(body.password);
    const name=purpose==='invite'?nameValue(body.name):'';
    return txn(()=>{
      const t=validTicket(body.token,purpose);
      let m;
      if(purpose==='invite'){
        if(byEmail.get(t.email))throw new Problem(409,'That email already has an account.');
        const id=randomUUID();
        createMember.run(id,name,t.email,t.role,pass,now(),0);
        m=byId.get(id);
        audit(id,'Accepted invitation',m.email);
      }else{
        m=byId.get(t.member_id);
        if(!m?.active)throw new Problem(404,'This reset link is no longer available.');
        db.prepare('UPDATE member SET password_hash=?, change_required=0 WHERE id=?').run(pass,m.id);
        dropSessions.run(m.id);
        audit(m.id,'Reset password',m.email);
      }
      db.prepare('UPDATE access_ticket SET consumed=? WHERE id=?').run(now(),t.id);
      return newSession(byId.get(m.id));
    });
  }
  function cancelInvite(actor,id) {
    return txn(()=>{
      const t=db.prepare("SELECT * FROM access_ticket WHERE id=? AND purpose='invite' AND consumed IS NULL AND expires>?").get(id,now());
      if(!t)throw new Problem(404,'No pending invitation with that ID.');
      db.prepare('UPDATE access_ticket SET consumed=? WHERE id=?').run(now(),id);
      audit(actor,'Revoked invitation',t.email);
      return {ok:true};
    });
  }
  function setActive(actor,id,active) {
    if(typeof active!=='boolean')throw new Problem(422,'Provide an account status.');
    if(actor===id)throw new Problem(409,'You can’t change your own account status.');
    return txn(()=>{
      const m=byId.get(id);
      if(!m)throw new Problem(404,'Account not found.');
      if(!!m.active===active)return safe(m);
      if(!active&&m.role==='admin'&&db.prepare("SELECT COUNT(*) AS n FROM member WHERE role='admin' AND active=1").get().n<=1)throw new Problem(409,'Keep at least one active administrator.');
      db.prepare('UPDATE member SET active=? WHERE id=?').run(Number(active),id);
      if(!active){
        dropSessions.run(id);
        revoke.run(now(),m.email,'reset');
      }
      audit(actor,active?'Enabled account':'Disabled account',m.email);
      return safe(byId.get(id));
    });
  }
  function setRole(actor,id,role) {
    if(!roles.includes(role))throw new Problem(422,'Choose Admin, Staff or Client.');
    if(actor===id)throw new Problem(409,'You can’t change your own role.');
    return txn(()=>{
      const m=byId.get(id);
      if(!m)throw new Problem(404,'Account not found.');
      if(m.role===role)return safe(m);
      if(m.active&&m.role==='admin'&&db.prepare("SELECT COUNT(*) AS n FROM member WHERE role='admin' AND active=1").get().n<=1)throw new Problem(409,'Keep at least one active administrator.');
      db.prepare('UPDATE member SET role=? WHERE id=?').run(role,id);
      dropSessions.run(id);
      audit(actor,'Changed role to '+role,m.email);
      return safe(byId.get(id));
    });
  }
  async function changePassword(user,body={}) {
    const m=byId.get(user.id);
    if(!m||!await verifyPassword(body.currentPassword,m.password_hash))throw new Problem(422,'Current password is not correct.');
    if(body.password===body.currentPassword)throw new Problem(422,'Choose a password different from your current one.');
    const pass=await hashPassword(body.password);
    return txn(()=>{
      const current=byId.get(m.id);
      if(!current?.active||current.password_hash!==m.password_hash||!db.prepare('SELECT 1 FROM login_session WHERE token=? AND expires>?').get(user.sessionKey,now()))throw new Problem(409,'Account or session changed. Sign in again.');
      db.prepare('UPDATE member SET password_hash=?, change_required=0 WHERE id=?').run(pass,m.id);
      dropSessions.run(m.id);
      revoke.run(now(),m.email,'reset');
      audit(m.id,'Changed password',m.email);
      return newSession(byId.get(m.id));
    });
  }
  function directory() {
    return {
      users:db.prepare('SELECT id,name,email,role,active,change_required FROM member ORDER BY added_at,id').all().map(safe),
      invites:db.prepare("SELECT id,email,role,expires FROM access_ticket WHERE purpose='invite' AND consumed IS NULL AND expires>? ORDER BY expires DESC").all(now()),
      audit:db.prepare('SELECT a.seq,a.label,a.target,a.at,m.name AS actor FROM account_audit a JOIN member m ON a.actor=m.id ORDER BY a.seq DESC LIMIT 20').all(),
    };
  }
  return { setup, setupRequired, logIn, session, logout, provision, reset, inspect, redeem, cancelInvite, setActive, setRole, changePassword, directory, close:()=>db.close() };
}
