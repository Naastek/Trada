import { expect, it, vi } from 'vitest'
import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { createTaskAssigneeDirectory } from './taskAssignees.js'

it('uses the existing authorized PassAuth directory and returns only valid minimal identities', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({accounts:[{id:'qa-member',displayName:'维护人',username:'private-login'}, {id:'qa-admin',displayName:'管理员',isPlatformAdmin:true},{id:'invalid',displayName:''}]}),{status:200}))
  const accounts = await createTaskAssigneeDirectory({platformBaseUrl:'http://127.0.0.1:9999/internal/passauth/verify-module-access',internalToken:'synthetic-token',fetcher})()
  expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:9999/internal/passauth/module-users/folio?includePlatformAdmins=true',expect.objectContaining({headers:{[INTERNAL_PLATFORM_TOKEN_HEADER]:'synthetic-token'},redirect:'error'}))
  expect(accounts).toEqual(expect.arrayContaining([{id:'qa-member',displayName:'维护人'},{id:'qa-admin',displayName:'管理员',isPlatformAdmin:true}]))
  expect(accounts).toHaveLength(2)
  expect(accounts.some(account=>Object.hasOwn(account,'username'))).toBe(false)
})

it('fails closed without credentials before issuing a directory request', async () => {
  const fetcher=vi.fn()
  await expect(createTaskAssigneeDirectory({platformBaseUrl:'http://127.0.0.1:9999',internalToken:undefined,fetcher})()).rejects.toMatchObject({status:503})
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([new Response('private server error',{status:500}),new Response('{"users":[]}',{status:200})])('does not accept an unavailable or malformed directory', async response => {
  const fetcher=vi.fn(async()=>response)
  await expect(createTaskAssigneeDirectory({platformBaseUrl:'http://127.0.0.1:9999',internalToken:'synthetic-token',fetcher})()).rejects.toMatchObject({status:503})
})
