import { and, desc, eq, gte, lt, or } from 'drizzle-orm';
import Elysia, { t } from 'elysia';
import { lifeTodos, pomodoroSessions } from '../db/schema';
import { setup } from '../setup';
import { getDB } from '../utils/di';

export function PomodoroService() {
  const db = getDB();
  return new Elysia({ aot: false }).use(setup()).group('/pomodoro', group => group
    .get('/sessions', async ({ uid, lifeAccess, set, query }) => {
      if (!uid || !lifeAccess) { set.status = 403; return 'Private Life access is required'; }
      const month = query.month || new Date(Date.now()+8*3600000).toISOString().slice(0,7);
      const start = new Date(`${month}-01T00:00:00+08:00`);
      const next = new Date(`${month}-01T00:00:00Z`);
      next.setUTCMonth(next.getUTCMonth()+1);
      const end = new Date(next.getTime()-8*3600000);
      const cursor=query.before?.split(':').map(Number);
      const before=cursor?new Date(cursor[0]):undefined;
      if(cursor&&(!cursor.every(Number.isSafeInteger)||!Number.isFinite(before?.getTime()))){set.status=400;return;}
      return db.query.pomodoroSessions.findMany({
        where: and(eq(pomodoroSessions.ownerId, uid), gte(pomodoroSessions.startedAt, start), lt(pomodoroSessions.startedAt, end),
          before&&cursor?or(lt(pomodoroSessions.startedAt,before),and(eq(pomodoroSessions.startedAt,before),lt(pomodoroSessions.id,cursor[1]))):undefined),
        orderBy: [desc(pomodoroSessions.startedAt),desc(pomodoroSessions.id)],
        limit: query.limit??500,
      });
    }, { query: t.Object({ month: t.Optional(t.String({ pattern: '^\\d{4}-(?:0[1-9]|1[0-2])$' })),
      before:t.Optional(t.String({pattern:'^-?\\d{1,15}:[1-9]\\d{0,14}$'})),limit:t.Optional(t.Numeric({minimum:1,maximum:500,multipleOf:1})) }) })
    .post('/sessions', async ({ uid, lifeAccess, set, body }) => {
      if (!uid || !lifeAccess) { set.status = 403; return 'Private Life access is required'; }
      const startedAt = new Date(body.startedAt); const endedAt = new Date(body.endedAt);
      if (!Number.isFinite(startedAt.getTime()) || !Number.isFinite(endedAt.getTime()) || endedAt <= startedAt) { set.status = 400; return 'Invalid session time'; }
      if (endedAt.getTime() - startedAt.getTime() < 5 * 60_000) return { ignored: true };
      const clientKey = body.clientKey || startedAt.toISOString();
      const existing = await db.query.pomodoroSessions.findFirst({ where: and(eq(pomodoroSessions.ownerId, uid), eq(pomodoroSessions.clientKey, clientKey)) });
      if (existing) return { id: existing.id };
      // A deleted or cross-account todo becomes an unlinked historical session.
      // The taskName snapshot stays intact, and no foreign todo id is stored.
      const linkedById = body.todoId
        ? await db.query.lifeTodos.findFirst({ where: and(eq(lifeTodos.id, body.todoId), eq(lifeTodos.ownerId, uid)) })
        : null;
      const linkedTodo = linkedById ?? (body.todoClientKey
        ? await db.query.lifeTodos.findFirst({ where: and(eq(lifeTodos.clientKey, body.todoClientKey), eq(lifeTodos.ownerId, uid)) })
        : null);
      const result = await db.insert(pomodoroSessions).values({
        ownerId: uid, startedAt, endedAt, focusMinutes: body.focusMinutes,
        breakMinutes: body.breakMinutes, roundIndex: body.roundIndex, completed: body.completed ? 1 : 0,
        taskName: body.taskName || '', completedEarly: body.completedEarly ? 1 : 0,
        todoId: linkedTodo?.id ?? null,
        clientKey,
      }).onConflictDoNothing().returning({ id: pomodoroSessions.id });
      if (result[0]) return result[0];
      const raced = await db.query.pomodoroSessions.findFirst({ where: and(eq(pomodoroSessions.ownerId, uid), eq(pomodoroSessions.clientKey, clientKey)) });
      if (raced) return { id: raced.id };
      set.status = 409;
      return 'Session could not be saved';
    }, { body: t.Object({
      startedAt: t.String(), endedAt: t.String(),
      focusMinutes: t.Integer({ minimum: 5, maximum: 180 }),
      breakMinutes: t.Integer({ minimum: 1, maximum: 60 }),
      roundIndex: t.Integer({ minimum: 1, maximum: 20 }),
      completed: t.Boolean(),
      taskName: t.Optional(t.String({ maxLength: 160 })),
      todoId: t.Optional(t.Integer({ minimum: 1 })),
      todoClientKey: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      clientKey: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      completedEarly: t.Optional(t.Boolean()),
    }) })
  );
}
