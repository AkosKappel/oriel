import { store } from '#/data/client'
import type { Member, MemberRole, Space } from '#/data/schema'
import { useAccount } from '#/lib/account'
import { useRows } from '#/lib/use-rows'
import { m } from '#/paraglide/messages.js'

export type SpaceView = Space & {
  role: MemberRole
  personal: boolean
  members: Member[]
}

export const canEdit = (role: MemberRole | undefined) =>
  role === 'owner' || role === 'editor'

/**
 * The signed-in user's spaces with their role in each, from the synced tables (so it works
 * offline). Personal first, then by name. Empty without an account.
 */
export function useSpaces() {
  const account = useAccount()
  const { data: spaces, isLoading } = useRows(store.spaces)
  const { data: members } = useRows(store.members)

  const views: SpaceView[] = []
  for (const space of account ? spaces : []) {
    const spaceMembers = members.filter(
      (member) => member.space_id === space.id,
    )
    const mine = spaceMembers.find(
      (member) => member.user_id === account?.userId,
    )
    if (!mine) continue
    const personal = space.personal_owner_id !== null
    views.push({
      ...space,
      // Stored as "Personal" and never renamed, so it is named in the page's language.
      name: personal ? m.space_personal_name() : space.name,
      role: mine.role,
      personal,
      members: spaceMembers.sort((a, b) =>
        a.member_name.localeCompare(b.member_name),
      ),
    })
  }
  views.sort(
    (a, b) =>
      Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name),
  )

  return {
    spaces: views,
    byId: new Map(views.map((space) => [space.id, space])),
    isLoading,
  }
}
