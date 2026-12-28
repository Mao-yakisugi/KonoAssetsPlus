import { AnimatedSetupPage } from '@/pages/AnimatedSetup'
import { commands } from '@/lib/bindings'
import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/setup')({
  loader: async () => {
    const loadStatus = await commands.getLoadStatus()
    if (!loadStatus.success) {
      throw redirect({
        to: '/',
      })
    }
    return null
  },
  gcTime: 0,
  component: RouteComponent,
})

function RouteComponent() {
  return <AnimatedSetupPage />
}
