// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

describe('users', () => {
  it('lets admins edit accounts, change passwords, and permanently delete accounts', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)

    const users = await admin.get('/api/users').expect(200)
    const jessie = users.body.rows.find((user: { username: string }) => user.username === 'jessie')
    expect(jessie).toBeTruthy()

    const updated = await admin.put(`/api/users/${jessie.id}`).send({
      username: 'jessie.ops',
      displayName: 'Jessie Ops',
      role: 'dashboard_viewer',
      status: 'active',
    }).expect(200)

    expect(updated.body.row).toEqual(
      expect.objectContaining({
        id: jessie.id,
        username: 'jessie.ops',
        display_name: 'Jessie Ops',
        role: 'dashboard_viewer',
        status: 'active',
      }),
    )

    await admin.put(`/api/users/${jessie.id}/password`).send({ password: 'NewJessie123!' }).expect(200)
    await request(app).post('/api/auth/login').send({ username: 'jessie.ops', password: 'NewJessie123!' }).expect(200)

    const deleted = await admin.delete(`/api/users/${jessie.id}`).expect(200)
    expect(deleted.body.row).toEqual(expect.objectContaining({ id: jessie.id, deleted: true }))
    await request(app).post('/api/auth/login').send({ username: 'jessie.ops', password: 'NewJessie123!' }).expect(401)

    const stored = await pool.query('select 1 from users where id = $1', [jessie.id])
    expect(stored.rowCount).toBe(0)

    const visibleUsers = await admin.get('/api/users').expect(200)
    expect(visibleUsers.body.rows.some((user: { id: string }) => user.id === jessie.id)).toBe(false)

    const deleteLog = await pool.query(
      `select old_value, new_value
       from operation_logs
       where object_type = 'user'
         and object_id = $1
         and action_type = 'delete'`,
      [jessie.id],
    )
    expect(deleteLog.rows[0].old_value).toBeNull()
    expect(deleteLog.rows[0].new_value).toEqual({ id: jessie.id, deleted: true })
  })

  it('prevents non-admins from managing accounts and admins from deleting themselves', async () => {
    const { app } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)

    const users = await admin.get('/api/users').expect(200)
    const adminUser = users.body.rows.find((user: { username: string }) => user.username === 'admin')
    const jessie = users.body.rows.find((user: { username: string }) => user.username === 'jessie')

    const nonAdmin = request.agent(app)
    await nonAdmin.post('/api/auth/login').send({ username: 'jessie', password: 'hwscjessie123321@#' }).expect(200)

    await nonAdmin.put(`/api/users/${jessie.id}`).send({
      username: 'blocked',
      displayName: 'Blocked',
      role: 'planner',
      status: 'active',
    }).expect(403)
    await nonAdmin.put(`/api/users/${jessie.id}/password`).send({ password: 'Blocked123!' }).expect(403)
    await nonAdmin.delete(`/api/users/${jessie.id}`).expect(403)

    await admin.delete(`/api/users/${adminUser.id}`).expect(400)
  })
})
