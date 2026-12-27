import { PreferenceTabIDs } from '@/pages/Preference/hook'
import { PreferenceContext } from '@/components/context/PreferenceContext'
import { Separator } from '@/components/ui/separator'
import { TabsContent } from '@/components/ui/tabs'
import { FC, useContext, useEffect, useState } from 'react'
import { UserProfile } from './components/UserProfile'
import { getVersion } from '@tauri-apps/api/app'
import { SiDiscord, SiGithub } from '@icons-pack/react-simple-icons'
import { Button } from '@/components/ui/button'
import { ExternalLink } from 'lucide-react'
import { useLocalization } from '@/hooks/use-localization'
import { usePlusI18n } from '@/lib/plus-i18n'
import { useToast } from '@/hooks/use-toast'

type Props = {
  id: PreferenceTabIDs
}

export const AboutTab: FC<Props> = ({ id }) => {
  const { t } = useLocalization()
  const { pt } = usePlusI18n()
  const { toast } = useToast()
  const { preference } = useContext(PreferenceContext)
  const [version, setVersion] = useState('X.X.X')
  const autoUpdateEnabled = preference.autoUpdate ?? true
  const channelLabel =
    preference.updateChannel === 'PreRelease'
      ? t('preference:settings:update-channel:pre-release')
      : t('preference:settings:update-channel:stable')

  useEffect(() => {
    const getAndSetVersion = async () => {
      const v = await getVersion()
      setVersion(v)
    }

    getAndSetVersion()
  }, [])

  const onVersionClick = async () => {
    await navigator.clipboard.writeText(`KonoAsset+Plus v${version} (Base v1.2.7-rc.1)`)

    toast({
      title: t('preference:toast-version-copied'),
      duration: 1500,
    })
  }

  return (
    <TabsContent value={id} className="mt-0 w-full h-screen overflow-y-auto">
      <div className="w-full py-8 px-4 flex flex-col items-center">
        <div className="grid grid-cols-8 w-[600px]">
          <div className="col-span-1" />
          <div className="col-span-6 flex justify-center items-center">
            <img src="/logo.png" className="w-12 h-12 select-none" />
            <h1 className="text-4xl ml-2 flex items-center gap-2">
              KonoAsset+Plus
              <span
                className="text-base text-muted-foreground select-none cursor-pointer hover:text-foreground transition-colors"
                onClick={onVersionClick}
                title="Click to copy version"
              >
                v{version}
              </span>
            </h1>
          </div>
          <div className="col-span-1" />
        </div>
        <div
          className="mt-1 text-xs text-muted-foreground select-none cursor-pointer hover:text-foreground transition-colors"
          onClick={onVersionClick}
          title="Click to copy version"
        >
          KonoAsset+Plus v{version} (Base v1.2.7-rc.1)
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <span className="inline-flex items-center rounded-full border border-border bg-muted px-3 py-0.5 text-xs font-medium text-muted-foreground">
            {t('preference:about:unofficial-fork-badge')}
          </span>
          <span className="inline-flex items-center rounded-full border border-border bg-muted/60 px-3 py-0.5 text-xs font-medium text-muted-foreground">
            {autoUpdateEnabled
              ? pt('about.updateStatus.enabled', { channel: channelLabel })
              : pt('about.updateStatus.disabled')}
          </span>
        </div>
        <div className="w-[600px] mt-5">
          <Separator />
        </div>
        <div className="mt-5 text-foreground text-center w-[600px]">
          {t('preference:about:description')}
        </div>
        <div className="w-[600px] mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-foreground">
          <p className="font-semibold">
            {t('preference:about:unofficial-notice-title')}
          </p>
          <p className="mt-1 text-muted-foreground leading-relaxed">
            {t('preference:about:unofficial-notice-body')}
          </p>
        </div>
        <div className="w-[600px] mt-4 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm text-foreground">
          <p className="font-semibold">{pt('about.plusSupportTitle')}</p>
          <p className="mt-1 text-muted-foreground leading-relaxed">
            {pt('about.plusSupportDesc')}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-3">
            <a
              href="https://github.com/Mao-yakisugi/KonoAssetsPlus"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 underline underline-offset-4 hover:opacity-80"
            >
              <SiGithub size={16} />
              <span>{pt('about.plusRepoLink')}</span>
            </a>
            <a
              href="https://github.com/Mao-yakisugi/KonoAssetsPlus/issues"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-sky-300 underline underline-offset-4 hover:opacity-80"
            >
              <ExternalLink size={14} />
              <span>{pt('about.plusIssuesLink')}</span>
            </a>
          </div>
        </div>
        <div className="w-[600px] mt-6 flex flex-col items-center">
          <div className="flex flex-row items-center space-x-4 mb-4 w-[600px]">
            <Separator className="flex shrink" />
            <p className="text-xs text-muted-foreground flex shrink-0">
              {pt('about.upstreamCreditsLabel')}
            </p>
            <Separator className="flex shrink" />
          </div>
          <div className="w-full flex flex-row items-center">
            <div className="w-1/2 flex flex-col items-center gap-2">
              <div className="flex flex-row space-x-5 items-center">
                <a
                  href="https://github.com/siloneco/KonoAsset"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Upstream siloneco/KonoAsset GitHub (Credits / Reference only)"
                  className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
                >
                  <SiGithub size={20} />
                  <span>siloneco/KonoAsset</span>
                </a>
                <a
                  href="https://go.konoasset.dev/discord"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Upstream KonoAsset Discord (Not for KonoAsset+Plus support)"
                  className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
                >
                  <SiDiscord size={20} />
                  <span>{pt('about.upstreamDiscord')}</span>
                </a>
              </div>
            </div>
            <div className="w-1/2 flex flex-col items-center">
              <div className="flex flex-row space-x-6">
                <a
                  href="https://github.com/siloneco/KonoAsset/blob/develop/CHANGELOG.md"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Button variant="secondary" size="sm">
                    <ExternalLink />
                    {pt('about.upstreamChangelog')}
                  </Button>
                </a>
              </div>
            </div>
          </div>
        </div>
        <div className="flex flex-col items-center mt-6 space-y-4">
          <div className="flex flex-row items-center space-x-4 w-[600px]">
            <Separator className="flex shrink" />
            <p className="text-foreground text-nowrap flex shrink-0">
              {t('preference:about:members')}
            </p>
            <Separator className="flex shrink" />
          </div>
          <div className="flex flex-row space-x-10">
            <UserProfile
              name="siloneco"
              iconUrl="/avatars/siloneco.jpg"
              xUsername="siloneco_vrc"
              githubUsername="siloneco"
            />
            <UserProfile
              name="Raifa"
              iconUrl="/avatars/Raifa.jpg"
              xUsername="raifa_trtr"
              githubUsername="Raifa21"
            />
            <UserProfile
              name="じゃんくま"
              iconUrl="/avatars/Jan_kuma.jpg"
              xUsername="Jan_kumaVRC"
            />
            <UserProfile
              name="ぷこるふ"
              iconUrl="/avatars/pukorufu.jpg"
              xUsername="pukorufu"
              githubUsername="puk06"
            />
          </div>
          <p className="text-muted-foreground">
            {t('preference:about:extra-members-text')}
          </p>
        </div>
        <div className="flex flex-col items-center mt-6 space-y-3 w-[600px]">
          <div className="flex flex-row items-center space-x-4 w-full">
            <Separator className="flex shrink" />
            <p className="text-foreground flex shrink-0">
              {t('preference:about:license')}
            </p>
            <Separator className="flex shrink" />
          </div>
          <div className="w-full rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground space-y-2 leading-relaxed">
            <p>{t('preference:about:license-code')}</p>
            <p>
              {t('preference:about:license-icon')}{' '}
              <a
                href="https://creativecommons.org/licenses/by/4.0/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-foreground"
              >
                CC BY 4.0
              </a>
              {' / '}
              <a
                href="https://github.com/siloneco/KonoAsset"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-foreground"
              >
                siloneco/KonoAsset
              </a>
            </p>
          </div>
        </div>
        <div className="flex flex-col items-center mt-6 space-y-4">
          <div className="flex flex-row items-center space-x-4 w-[600px]">
            <Separator className="flex shrink" />
            <p className="text-foreground flex shrink-0">
              {t('preference:about:support')}
            </p>
            <Separator className="flex shrink" />
          </div>
          <div className="flex flex-col items-center text-muted-foreground">
            <p>{t('preference:about:support-text-1')}</p>
            <p className="mt-6">{t('preference:about:support-text-2')}</p>
            <p>{t('preference:about:support-text-3')}</p>
            <p>{t('preference:about:support-text-4')}</p>
          </div>
        </div>
      </div>
    </TabsContent>
  )
}
