import { Route as TopPageRoute } from '@/routes'
import { useNavigate } from '@tanstack/react-router'

type ReturnProps = {
  backToTopPage: () => void
}

export const usePreferenceSidebar = (): ReturnProps => {
  const navigate = useNavigate()

  const backToTopPage = () => {
    const viewTransition = window.matchMedia('(prefers-reduced-motion: reduce)')
      .matches
      ? undefined
      : { types: ['default-transition'] }

    navigate({
      to: TopPageRoute.to,
      viewTransition,
    })
  }

  return {
    backToTopPage,
  }
}
