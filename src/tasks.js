import { z } from 'zod';

export const status = z.enum(['pending', 'working', 'waiting', 'done']);
export const taskId = z.string().regex(/^(main|[a-f0-9-]{36})$/);
export const content = z.string().trim().min(1).max(16000);
export const titleField = z.string().trim().min(1).max(100);
export const newTask = z.object({
  body: content,
  title: titleField.optional(),
  parent_id: taskId.optional(),
  summary: content.optional(),
}).refine(input => Boolean(input.parent_id) === Boolean(input.summary), '分岐には元タスクと要約が必要です。');

const columns = 'id,title,status,parent_id,pinned,archived,created_at,updated_at,(dot_latest>read_through) AS unread';
const stamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class Tasks {
  constructor(db) {
    this.db = db;
  }

  async list({ state, query = '', includeArchived = true, before, limit } = {}) {
    const conditions = [];
    const args = [];
    if (!includeArchived) conditions.push('archived=0');
    if (state) {
      conditions.push('status=?');
      args.push(state);
    }
    if (query) {
      conditions.push("(instr(lower(title),lower(?))>0 OR EXISTS (SELECT 1 FROM entries WHERE task_id=tasks.id AND kind<>'status' AND instr(lower(body),lower(?))>0))");
      args.push(query, query);
    }
    if (before) {
      conditions.push('(updated_at < ? OR (updated_at = ? AND id > ?))');
      args.push(before.updated_at, before.updated_at, before.id);
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const window = limit ? 'LIMIT ?' : '';
    if (limit) args.push(limit);
    const result = await this.db.prepare(
      `SELECT ${columns} FROM tasks ${where} ORDER BY updated_at DESC,id ASC ${window}`,
    ).bind(...args).all();
    return result.results;
  }

  async get(id, { after = 0, limit = 100 } = {}) {
    const [task, history] = await this.db.batch([
      this.db.prepare(`SELECT ${columns} FROM tasks WHERE id=?`).bind(id),
      this.db.prepare('SELECT seq,kind,body,created_at FROM entries WHERE task_id=? AND seq>? ORDER BY seq LIMIT ?').bind(id, after, limit + 1),
    ]);
    if (!task.results.length) throw new AppError(404, 'タスクが見つかりません。');
    const entries = history.results.slice(0, limit);
    return {
      task: task.results[0],
      entries,
      next_after: history.results.length > limit ? entries.at(-1).seq : null,
    };
  }

  async create({ body, title, parent_id, summary }, role = 'user') {
    const id = crypto.randomUUID();
    const firstLine = body.split('\n').find(line => line.trim()) ?? '新しいタスク';
    const heading = title ?? Array.from(firstLine.replace(/^\s*#+\s+/, '').trim()).slice(0, 36).join('');
    const statements = [
      this.db.prepare('INSERT INTO tasks(id,title,parent_id) VALUES (?,?,?)').bind(id, heading || '新しいタスク', parent_id ?? null),
    ];
    if (summary) statements.push(this.entry(id, 'summary', summary));
    statements.push(this.entry(id, role === 'dot' ? 'progress' : 'user', body));
    try {
      await this.db.batch(statements);
    } catch (error) {
      if (String(error).includes('FOREIGN KEY constraint failed')) throw new AppError(404, '元タスクが見つかりません。');
      throw error;
    }
    return this.get(id);
  }

  entry(id, kind, body) {
    return this.db.prepare('INSERT INTO entries(id,task_id,kind,body) VALUES (?,?,?,?)')
      .bind(crypto.randomUUID(), id, kind, body);
  }

  async append(id, body, messageId) {
    const result = await this.db.prepare(`
      INSERT INTO entries(id,task_id,kind,body)
      SELECT ?,id,'user',? FROM tasks WHERE id=? AND archived=0
      ON CONFLICT(id) DO NOTHING
    `).bind(messageId, body, id).run();
    if (!result.meta.changes) {
      const same = await this.db.prepare(
        "SELECT seq FROM entries WHERE id=? AND task_id=? AND kind='user' AND body=?",
      ).bind(messageId, id, body).first();
      if (!same) await this.conflict(id, 'アーカイブ済みのタスクには追記できません。');
    }
    return { id };
  }

  async update(id, patch) {
    if (id === 'main' && ('pinned' in patch || 'archived' in patch || 'title' in patch)) {
      throw new AppError(409, 'メインの名前と表示位置は固定です。');
    }
    const columns = Object.keys(patch);
    const assignments = columns.map(name => `${name}=?`);
    const args = columns.map(name => typeof patch[name] === 'boolean' ? Number(patch[name]) : patch[name]);
    if (patch.status === 'pending' || patch.status === 'done') assignments.push('claim=NULL');
    if (patch.archived === true) {
      assignments.push("status=CASE WHEN status='working' THEN 'pending' ELSE status END", 'claim=NULL');
    }
    const result = await this.db.prepare(
      `UPDATE tasks SET ${assignments.join(',')},updated_at=${stamp} WHERE id=?`,
    ).bind(...args, id).run();
    if (!result.meta.changes) throw new AppError(404, 'タスクが見つかりません。');
    return { id };
  }

  async remove(id) {
    if (id === 'main') throw new AppError(409, 'メインは削除できません。');
    const result = await this.db.prepare('DELETE FROM tasks WHERE id=?').bind(id).run();
    if (!result.meta.changes) throw new AppError(404, 'タスクが見つかりません。');
    return { id };
  }

  async markRead(id, through) {
    await this.db.prepare(`
      UPDATE tasks SET read_through=MIN(?,dot_latest)
      WHERE id=? AND read_through<MIN(?,dot_latest)
    `).bind(through, id, through).run();
    return { id };
  }

  async cursor() {
    return this.db.prepare('SELECT cursor FROM sync_clock WHERE id=1').first('cursor');
  }

  async claim(id) {
    const token = crypto.randomUUID();
    const result = await this.db.prepare(`
      UPDATE tasks SET status='working',claim=?,updated_at=${stamp}
      WHERE id=? AND status='pending' AND archived=0
    `).bind(token, id).run();
    if (!result.meta.changes) await this.conflict(id, '未着手のタスクだけを引き受けられます。');
    return { id, status: 'working', claim_token: token };
  }

  async dotEntry(id, claim, kind, body) {
    const result = await this.db.prepare(`
      INSERT INTO entries(id,task_id,kind,body)
      SELECT ?,id,?,? FROM tasks WHERE id=? AND status='working' AND archived=0 AND claim=?
    `).bind(crypto.randomUUID(), kind, body, id, claim).run();
    if (!result.meta.changes) await this.conflict(id, '現在の担当権がありません。状態を確認してください。');
    return { id, status: kind === 'question' ? 'waiting' : kind === 'completion' ? 'done' : 'working' };
  }

  async conflict(id, message) {
    if (!await this.db.prepare('SELECT id FROM tasks WHERE id=?').bind(id).first()) {
      throw new AppError(404, 'タスクが見つかりません。');
    }
    throw new AppError(409, message);
  }
}
