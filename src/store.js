import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { checks, daysFrom, normalizeBrief, Problem, stages, validateMove } from './workflow.js';

export function makeStore(file, { clock = () => new Date(), seed = true } = {}) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS brief (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, client TEXT NOT NULL,
      category TEXT NOT NULL, priority TEXT NOT NULL, outcome TEXT NOT NULL, due TEXT NOT NULL,
      stage TEXT NOT NULL, checks TEXT NOT NULL, created_at TEXT NOT NULL,
      delivered_at TEXT, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity (
      seq INTEGER PRIMARY KEY, brief_id TEXT NOT NULL REFERENCES brief(id),
      label TEXT NOT NULL, at TEXT NOT NULL
    );
  `);
  if (!db.prepare('PRAGMA table_info(brief)').all().some(c=>c.name==='owner')) {
    db.exec('ALTER TABLE brief ADD COLUMN owner TEXT');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS brief_owner ON brief(owner);
    CREATE TABLE IF NOT EXISTS brief_comment(
      seq INTEGER PRIMARY KEY, brief_id TEXT NOT NULL REFERENCES brief(id),
      author TEXT NOT NULL, audience TEXT NOT NULL CHECK(audience IN ('shared','internal')),
      message TEXT NOT NULL, at TEXT NOT NULL
    );
  `);
  const timestamp = () => new Date(clock()).toISOString();
  const insert = db.prepare('INSERT INTO brief(id,title,client,category,priority,outcome,due,stage,checks,created_at,delivered_at,version,owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const log = db.prepare('INSERT INTO activity(brief_id, label, at) VALUES (?, ?, ?)');
  const byId = db.prepare('SELECT * FROM brief WHERE id=?');
  const loading = db.prepare('SELECT * FROM brief ORDER BY created_at DESC, id');
  const mine = db.prepare('SELECT * FROM brief WHERE owner=? ORDER BY created_at DESC, id');
  const comments = db.prepare('SELECT seq, author, audience, message, at FROM brief_comment WHERE brief_id=? ORDER BY seq');
  const commentAdd = db.prepare('INSERT INTO brief_comment(brief_id,author,audience,message,at) VALUES (?,?,?,?,?)');
  const events = db.prepare('SELECT label, at FROM activity WHERE brief_id=? ORDER BY seq DESC');
  const update = db.prepare('UPDATE brief SET stage=?, checks=?, delivered_at=?, version=version+1 WHERE id=? AND version=?');
  const revise = db.prepare('UPDATE brief SET title=?, client=?, priority=?, outcome=?, due=?, version=version+1 WHERE id=? AND version=?');
  const txn = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  function adapt(x) {
    if (!x) throw new Problem(404, 'Brief not found.');
    return { id:x.id, title:x.title, client:x.client, category:x.category,
      priority:x.priority, outcome:x.outcome, due:x.due, stage:x.stage,
      checks:JSON.parse(x.checks), createdAt:x.created_at, deliveredAt:x.delivered_at, version:x.version, owner:x.owner };
  }
  const get = id => ({...adapt(byId.get(id)), events: events.all(id), comments:comments.all(id)});
  function add(data, owner=null) {
    const b = normalizeBrief(data);
    return txn(() => {
      const id = randomUUID(), now = timestamp();
      insert.run(id,b.title,b.client,b.category,b.priority,b.outcome,b.due,'Inbox',JSON.stringify(checks[b.category].map(() => false)),now,null,1,owner);
      log.run(id,'Brief submitted',now);
      return get(id);
    });
  }
  function change(id, data) {
    return txn(() => {
      const row = get(id);
      if (!data || !Number.isInteger(data.version) || data.version !== row.version) {
        throw new Problem(409, 'This brief changed in another tab. Reload and try again.');
      }
      const now = timestamp();
      if (data.kind === 'edit') {
        if (row.stage === 'Delivered') throw new Problem(409, 'Reopen this brief to edit it.');
        const b = normalizeBrief({ ...data, category:row.category });
        revise.run(b.title,b.client,b.priority,b.outcome,b.due,id,row.version);
        log.run(id,'Brief details updated',now);
      } else if (data.kind === 'move') {
        validateMove(row, data.stage);
        if(data.stage === row.stage) return row;
        update.run(data.stage,JSON.stringify(row.checks),data.stage==='Delivered'?now:null,id,row.version);
        log.run(id,`${row.stage} → ${data.stage}`,now);
      } else if (data.kind === 'check') {
        if (row.stage !== 'Review') throw new Problem(409,'Release checks are only editable in Review.');
        if (!Number.isInteger(data.index) || data.index < 0 || data.index >= row.checks.length || typeof data.done !== 'boolean') {
          throw new Problem(422,'Unknown checklist item.');
        }
        if(row.checks[data.index] === data.done) return row;
        row.checks[data.index] = data.done;
        update.run(row.stage,JSON.stringify(row.checks),null,id,row.version);
        log.run(id,`${data.done?'Checked':'Unchecked'}: ${checks[row.category][data.index]}`,now);
      } else throw new Problem(422, 'Unknown change type.');
      return get(id);
    });
  }
  if (!db.prepare("SELECT value FROM meta WHERE key='seeded'").get()) txn(() => {
    if (seed) {
      const examples = [
        ['Add a French welcome page','Northline Studio','Website','High',2,0,'Publish a responsive French landing page with an approved headline and working enquiry link.',0],
        ['Tighten the checkout step','Alba Goods','Design','Normal',3,1,'Make delivery cost and the next step visible before customers enter their address.',0],
        ['Clean up the events archive','Fieldwork Press','SEO / Content','Normal',-2,2,'Group archived events by year with short titles and consistent previews.',0],
        ['Track quote-form completions','Northline Studio','Analytics','High',1,3,'Count confirmed submissions and ignore form retries and validation errors.',0],
        ['Update course detail pages','Commonroom','Website','Low',7,1,'Make dates, time zone and the enrollment link visible on mobile without scrolling through the full description.',0],
        ['Draft the help-centre navigation','Alba Goods','Design','Normal',5,0,'Separate order questions from product instructions and test the labels against common tasks.',0],
        ['Rewrite category page titles','Fieldwork Press','SEO / Content','Normal',-7,4,'Give category pages distinct titles and accurate descriptions.',2],
        ['Build the venue enquiry page','Commonroom','Website','High',-4,4,'Publish a mobile-friendly venue page with clear contact and accessibility information.',-1],
        ['Verify newsletter attribution','Fieldwork Press','Analytics','Low',-8,4,'Document newsletter signup events and compare events to sample records.',1],
        ['Ship the new workshop filters','Commonroom','Website','Normal',-1,4,'Let visitors find workshops by topic and availability using the keyboard.',0],
        ['Review account empty states','Alba Goods','Design','High',-1,3,'Replace blank order histories with clear instructions and a next step.',0],
      ];
      const base = Number(clock());
      for (const [i,e] of examples.entries()) {
        const [title,client,category,priority,due,stage,outcome,early] = e;
        const id = `sample-${i+1}`;
        const closed = stage===4 ? new Date(base + (due-early)*86_400_000).toISOString() : null;
        const born = new Date((closed?+new Date(closed):base) - (i%5+1)*86_400_000).toISOString();
        const checklist=checks[category].map((_,j)=>stage===4 || (stage===3 && j<i%3));
        insert.run(id,title,client,category,priority,outcome,daysFrom(base,due),stages[stage],JSON.stringify(checklist),born,closed,1,null);
        log.run(id,'Sample brief added',born);
        if(stage) log.run(id,`Sample state: ${stages[stage]}`,closed||timestamp());
      }
    }
    db.prepare("INSERT INTO meta VALUES ('seeded',?)").run(timestamp());
  });
  function comment(id, actor, data) {
    if(!['shared','internal'].includes(data.audience))throw new Problem(422,'Choose who can read the message.');
    if(actor.role==='client'&&data.audience!=='shared')throw new Problem(403,'Clients can only post shared messages.');
    const msg=typeof data.message==='string'?data.message.trim():'';
    if(msg.length<2||msg.length>800)throw new Problem(422,'Message must be 2–800 characters.');
    return txn(()=>{
      get(id);
      commentAdd.run(id,actor.name,data.audience,msg,timestamp());
      return get(id);
    });
  }
  return { list: (owner) => (owner ? mine.all(owner) : loading.all()).map(adapt), get, add, change, comment, close: () => db.close() };
}
