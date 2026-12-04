'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { apiGet, apiPatch, apiPost } from '@/lib/api'

/**
 * The platform admin console.
 *
 * Two panels, because the two jobs are different: create a tenant (a form, run
 * rarely, and the only way a tenant begins), and operate existing ones (a list, read
 * constantly). Everything here is a request to `/api/admin/*`, which re-checks the
 * caller's grant on every call — the page being rendered proves nothing.
 *
 * The email result is surfaced rather than swallowed. `emailDelivered: false` still
 * means the tenant exists in `pending_invitation`; the operator needs to know a
 * resend is owed before the invited owner ever hears from us.
 */

interface AdminTenant {
  id: string
  name: string
  slug: string | null
  status: string
  createdAt: string
  ownerEmail: string | null
  memberCount: number
}

interface AdminAction {
  id: string
  action: string
  reference: string | null
  businessId: string
  createdAt: string
}

interface AdminData {
  admin: { role: string }
  tenants: AdminTenant[]
  actions: AdminAction[]
}

interface InviteResponse {
  businessId: string
  emailDelivered: boolean
  emailError?: string
}

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  pending_invitation: 'Pending invitation',
  suspended_billing: 'Suspended (billing)',
  suspended_compliance: 'Suspended (compliance)',
  deleted: 'Deleted',
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === 'active'
      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
      : status === 'pending_invitation'
        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
        : 'bg-red-500/10 text-red-700 dark:text-red-400'
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

export default function AdminConsole({ adminRole }: { adminRole: string }) {
  const queryClient = useQueryClient()
  const [businessName, setBusinessName] = useState('')
  const [email, setEmail] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const admin = useQuery<AdminData>({
    queryKey: ['admin', 'businesses'],
    queryFn: () => apiGet<AdminData>('/api/admin/businesses'),
  })

  const invite = useMutation<InviteResponse, Error, { businessName: string; email: string }>({
    mutationFn: (input) => apiPost<InviteResponse>('/api/admin/businesses', input),
    onSuccess: (result) => {
      setBusinessName('')
      setEmail('')
      setNotice(
        result.emailDelivered
          ? 'Tenant created and the invitation was sent.'
          : `Tenant created and pending, but the email did not send: ${result.emailError ?? 'unknown error'}. Resend when the mail provider is reachable.`,
      )
      queryClient.invalidateQueries({ queryKey: ['admin', 'businesses'] })
    },
  })

  const setStatus = useMutation<
    { businessId: string; status: string },
    Error,
    { businessId: string; status: string }
  >({
    mutationFn: (input) =>
      apiPatch<{ businessId: string; status: string }>(
        `/api/admin/businesses/${input.businessId}`,
        { status: input.status },
      ),
    onSuccess: () => {
      // The list is the only truth; refetch rather than patch it locally, so a
      // concurrent change by another admin shows up instead of being overwritten
      // in the cache.
      setNotice(null)
      queryClient.invalidateQueries({ queryKey: ['admin', 'businesses'] })
    },
  })

  function onInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    invite.mutate({ businessName, email })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Tenants</h1>
          <p className="text-sm text-muted-foreground">
            Signed in as platform {adminRole}. Every action is written to the audit log.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => admin.refetch()}>
          Refresh
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Invite a business</CardTitle>
          <CardDescription>
            Creates the tenant in a pending state and emails the owner an accept link.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onInvite} className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="businessName">Business name</Label>
              <Input
                id="businessName"
                value={businessName}
                onChange={(event) => setBusinessName(event.target.value)}
                placeholder="Adeyemi Textiles Ltd"
                required
                minLength={2}
                disabled={invite.isPending}
              />
            </div>
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="email">Owner email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="owner@example.com"
                required
                disabled={invite.isPending}
              />
            </div>
            <Button type="submit" disabled={invite.isPending}>
              {invite.isPending ? 'Creating…' : 'Create and invite'}
            </Button>
          </form>

          {invite.isError ? (
            <Alert variant="destructive" className="mt-4">
              <AlertTitle>Could not create the tenant</AlertTitle>
              <AlertDescription>{invite.error.message}</AlertDescription>
            </Alert>
          ) : null}

          {notice ? (
            <Alert className="mt-4">
              <AlertTitle>Done</AlertTitle>
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>All tenants</CardTitle>
          <CardDescription>
            {admin.data ? `${admin.data.tenants.length} total` : 'Loading…'} · suspension is
            reversible; the audit row keeps who and when.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {admin.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load tenants</AlertTitle>
              <AlertDescription>{admin.error.message}</AlertDescription>
            </Alert>
          ) : null}

          {setStatus.isError ? (
            <Alert variant="destructive" className="mb-4">
              <AlertTitle>Could not change status</AlertTitle>
              <AlertDescription>{setStatus.error.message}</AlertDescription>
            </Alert>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th className="py-2 pr-4 font-medium">Business</th>
                  <th className="py-2 pr-4 font-medium">Owner</th>
                  <th className="py-2 pr-4 font-medium">Members</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {admin.data?.tenants.map((tenant) => (
                  <tr key={tenant.id} className="border-b last:border-0">
                    <td className="py-2 pr-4">
                      <span className="font-medium">{tenant.name}</span>
                      {tenant.slug ? (
                        <span className="ml-2 text-xs text-muted-foreground">{tenant.slug}</span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4 text-muted-foreground">
                      {tenant.ownerEmail ?? '—'}
                    </td>
                    <td className="py-2 pr-4 text-muted-foreground">{tenant.memberCount}</td>
                    <td className="py-2 pr-4">
                      <StatusPill status={tenant.status} />
                    </td>
                    <td className="py-2">
                      <div className="flex gap-2">
                        {tenant.status === 'active' ? (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={setStatus.isPending}
                            onClick={() =>
                              setStatus.mutate({
                                businessId: tenant.id,
                                status: 'suspended_billing',
                              })
                            }
                          >
                            Suspend
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={setStatus.isPending}
                            onClick={() =>
                              setStatus.mutate({ businessId: tenant.id, status: 'active' })
                            }
                          >
                            Activate
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {admin.data && admin.data.tenants.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-muted-foreground">
                      No tenants yet. Invite the first one above.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent admin actions</CardTitle>
          <CardDescription>The audit trail for cross-tenant access.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-2 text-sm">
            {admin.data?.actions.map((action) => (
              <li key={action.id} className="flex justify-between gap-4 border-b pb-2 last:border-0">
                <span>
                  <span className="font-mono text-xs">{action.action}</span>
                  {action.reference ? (
                    <span className="ml-2 text-muted-foreground">{action.reference}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {new Date(action.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
            {admin.data && admin.data.actions.length === 0 ? (
              <li className="text-muted-foreground">Nothing recorded yet.</li>
            ) : null}
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
