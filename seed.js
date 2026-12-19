/* Seed script: populates the DB with example data. Run with `npm run seed`. */
const { TaskDb } = require('./db');

if (TaskDb.getLists().length > 1) {
  console.log('Database already has lists; skipping seed.');
  process.exit(0);
}

// The default list ("My Task List") is auto-created on first DB access.
const lists = TaskDb.getLists();
let personal = lists[0];
if (!personal) {
  personal = TaskDb.createList('Personal');
} else {
  TaskDb.updateList(personal.id, { title: 'Personal' });
}
const work = TaskDb.createList('Work');

const today = new Date();
const iso = (offsetDays) => {
  const d = new Date(today);
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

// Personal list
const grocery = TaskDb.createTask(personal.id, { title: 'Grocery run', due: iso(2) });
TaskDb.createTask(personal.id, { title: 'Buy milk', parentId: grocery.id });
TaskDb.createTask(personal.id, { title: 'Buy coffee beans', parentId: grocery.id });
TaskDb.createTask(personal.id, {
  title: 'Call the dentist',
  due: iso(-1), // overdue
  notes: 'Ask about the Friday morning slots.',
});
TaskDb.createTask(personal.id, { title: 'Renew passport photos' });
const done = TaskDb.createTask(personal.id, { title: 'Water the plants' });
TaskDb.updateTask(done.id, { status: 'completed' });

// Work list
const report = TaskDb.createTask(work.id, {
  title: 'Finish Q4 report',
  due: iso(5),
  notes: 'Include the churn analysis section.\nDraft is in Docs.',
});
TaskDb.createTask(work.id, { title: 'Pull churn numbers from the warehouse', parentId: report.id, due: iso(1) });
TaskDb.createTask(work.id, { title: 'Review slides with Dana', parentId: report.id, due: iso(4) });
TaskDb.createTask(work.id, { title: 'Prep demo for Friday', due: iso(3) });

console.log('Seeded:');
for (const list of TaskDb.getLists()) {
  console.log(`  ${list.title}: ${TaskDb.getTasks(list.id).length} tasks`);
}