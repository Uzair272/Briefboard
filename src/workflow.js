export const stages = ['Inbox', 'Planned', 'In progress', 'Review', 'Delivered'];
export const categories = ['Website', 'Design', 'SEO / Content', 'Analytics'];
export const priorities = ['Low', 'Normal', 'High'];
export const checks = {
  'Website': ['Mobile layout reviewed', 'Keyboard navigation checked', 'Page metadata checked'],
  'Design': ['Mobile layout reviewed', 'Contrast checked', 'Stakeholder review complete'],
  'SEO / Content': ['Title and description reviewed', 'Heading structure checked', 'Indexing intent confirmed'],
  'Analytics': ['Event definition documented', 'Sample data checked', 'Metric owner confirmed'],
};

export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const DAY = 86_400_000;
export const dateKey = (value) => new Date(value).toISOString().slice(0, 10);
export const daysFrom = (clock, days) => dateKey(Number(clock) + days * DAY);

function field(input, name, min, max) {
  const value = typeof input[name] === 'string' ? input[name].trim() : '';
  if (value.length < min || value.length > max) {
    throw new Problem(422, `${name} must be ${min}–${max} characters.`);
  }
  return value;
}
export function normalizeBrief(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Problem(422, 'A brief object is required.');
  const title = field(input, 'title', 4, 90);
  const client = field(input, 'client', 2, 45);
  const outcome = field(input, 'outcome', 12, 360);
  if (!categories.includes(input.category)) throw new Problem(422, 'Choose a category.');
  if (!priorities.includes(input.priority)) throw new Problem(422, 'Choose a priority.');
  const due = input.due === undefined ? '' : input.due;
  if (typeof due !== 'string' || (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due)) || dateKey(due) !== due))) {
    throw new Problem(422, 'Due date must be a valid calendar date.');
  }
  return { title, client, outcome, category: input.category, priority: input.priority, due };
}
export function validateMove(row, target) {
  if (!stages.includes(target)) throw new Problem(422, 'Unknown stage.');
  const offset = stages.indexOf(target) - stages.indexOf(row.stage);
  if (offset === 0) return;
  if (Math.abs(offset) !== 1) throw new Problem(409, 'Move one stage at a time.');
  if (target === 'Delivered' && !row.checks.every(Boolean)) throw new Problem(409, 'Complete the release checklist before delivering.');
}
export function summarize(rows, clock) {
  const today = dateKey(clock);
  const start = daysFrom(clock, -13);
  const open = rows.filter(r => r.stage !== 'Delivered');
  const completed = rows.filter(r => r.deliveredAt && dateKey(r.deliveredAt) >= start && dateKey(r.deliveredAt) <= today);
  const dated = completed.filter(r => r.due);
  const cycle = completed.map(r => (+new Date(r.deliveredAt) - +new Date(r.createdAt)) / DAY).sort((a,b) => a-b);
  const mid = Math.floor(cycle.length / 2);
  const median = cycle.length ? (cycle.length % 2 ? cycle[mid] : (cycle[mid-1]+cycle[mid])/2) : null;
  const onTime = dated.filter(r => dateKey(r.deliveredAt) <= r.due).length;
  return {
    today, start,
    open: open.length,
    overdue: open.filter(r => r.due && r.due < today).length,
    completed: completed.length,
    onTime, withDue: dated.length,
    median: median === null ? null : Math.round(median * 10) / 10,
    byStage: stages.map(label => ({ label, count: rows.filter(r => r.stage === label).length })),
    byCategory: categories.map(label => ({ label, count: open.filter(r => r.category === label).length })),
    trend: Array.from({length:14}, (_,i) => {
      const day = daysFrom(clock, i-13);
      return {day, count: completed.filter(r => dateKey(r.deliveredAt) === day).length};
    }),
  };
}
export function asCsv(rows) {
  function cell(value) {
    let v = String(value ?? '');
    if (/^[\s\uFEFF]*[=+@-]/.test(v) || /^[\t\r\n]/.test(v)) v = "'" + v;
    return '"' + v.replaceAll('"', '""') + '"';
  }
  const header = ['Title','Client','Category','Priority','Stage','Due date','Outcome','Created at','Delivered at'];
  return [header,...rows.map(r => [r.title,r.client,r.category,r.priority,r.stage,r.due,r.outcome,r.createdAt,r.deliveredAt])].map(a=>a.map(cell).join(',')).join('\r\n')+'\r\n';
}
