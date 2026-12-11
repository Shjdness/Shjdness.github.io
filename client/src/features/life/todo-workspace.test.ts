import { describe, expect, it } from 'vitest';
import { countdown, todoAgenda, todoColumn, todosInColumn } from './todo-workspace';
import type { LifeTodo } from './model';
const item = (id: number, patch: Partial<LifeTodo> = {}): LifeTodo => ({ id, type: 'task', completed: 0, content: `item ${id}`, ...patch });
describe('todo workspace views', () => {
  it('shows historical completed tasks and ideas once in successes', () => {
    const values = [item(1), item(2, { type: 'learn' }), item(3, { completed: 1 }), item(4, { type: 'learn', completed: 1 }), item(5, { type: 'success', completed: 1 }), item(6, { type: 'daily' })];
    expect(todosInColumn(values, 'success').map(value => value.id).sort()).toEqual([3,4,5]);
    expect(todosInColumn(values, 'task').map(value => value.id)).toEqual([1]);
    expect(todoColumn(values[5])).toBe('daily');
  });
  it('orders urgent tasks first and preserves daily reference ordering', () => {
    expect(todosInColumn([item(1, { deadlineAt: '2026-10-25' }), item(2, { deadlineAt: '2026-10-23' })], 'task').map(value => value.id)).toEqual([2,1]);
    expect(todosInColumn([item(1, { type: 'daily', sortOrder: 2 }), item(2, { type: 'daily', sortOrder: 1 })], 'daily').map(value => value.id)).toEqual([2,1]);
  });
  it('handles threshold, expiration, reload-time calculation and missing deadlines', () => {
    const task = { deadlineAt: '2026-10-25T10:00:00Z' };
    expect(countdown(task, Date.parse('2026-10-22T10:00:00Z')).label).toBe('剩余 72 小时 0 分');
    expect(countdown(task, Date.parse('2026-10-25T08:00:00Z')).level).toBe('urgent');
    expect(countdown(task, Date.parse('2026-10-25T11:00:00Z')).label).toBe('已超时 1 小时 0 分');
    expect(countdown({}, Date.now()).level).toBe('pending');
  });
  it('groups deadlines by Beijing days, retaining overdue tasks and excluding only today’s planned duplicates',()=>{
    const today='2026-12-11',now=Date.parse(today+'T09:30:00+08:00');
    const entries=[
      item(1,{deadlineAt:'2026-12-11T09:30:00+08:00'}),
      item(2,{deadlineAt:'2026-12-11T15:59:59Z'}),
      item(3,{deadlineAt:'2026-12-11T16:00:00Z'}),
      item(4,{deadlineAt:'2026-12-18T23:59:59+08:00'}),
      item(5,{deadlineAt:'2026-12-19T00:00:00+08:00'}),
      item(6,{deadlineAt:'2026-12-12',completed:1}),item(7,{deadlineAt:'invalid'}),
    ];
    const {overdue,dueToday,upcoming}=todoAgenda(entries,today,now,new Set([1,2,3]));
    expect(overdue.map(todo=>todo.id)).toEqual([1]);
    expect(dueToday).toEqual([]);
    expect(upcoming.map(todo=>todo.id)).toEqual([3,4]);
    expect(todoAgenda(entries,today,now,new Set()).dueToday.map(todo=>todo.id)).toEqual([2]);
  });
});
