import type { Meta, StoryObj } from '@storybook/react-vite'
import { InternalAssetCardMeatballMenu } from './'
import { fn, screen } from 'storybook/test'

const meta = {
  title: 'asset-card/components/AssetCardMeatballMenu',
  component: InternalAssetCardMeatballMenu,
  parameters: {
    layout: 'centered',
  },
  tags: [],
  argTypes: {
    className: { control: 'text' },
    onOpenBooth: { action: 'openBooth' },
    openEditAssetDialog: { action: 'openEditAssetDialog' },
    openDataManagementDialog: { action: 'openDataManagementDialog' },
    executeAssetDeletion: { action: 'executeAssetDeletion' },
    useTrashBin: { control: 'boolean' },
  },
  args: {
    className: '',
    onOpenBooth: fn(),
    openEditAssetDialog: fn(),
    openDataManagementDialog: fn(),
    executeAssetDeletion: fn(),
    useTrashBin: true,
  },
  render: (args) => {
    const executeAssetDeletion = async () => {
      args.executeAssetDeletion()
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }

    return (
      <InternalAssetCardMeatballMenu
        {...args}
        executeAssetDeletion={executeAssetDeletion}
      />
    )
  },
} satisfies Meta<typeof InternalAssetCardMeatballMenu>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole('button')
    await userEvent.click(button)
  },
}

export const WithoutBoothUrl: Story = {
  name: 'Without BOOTH URL',
  args: {
    onOpenBooth: undefined,
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole('button')
    await userEvent.click(button)

    const boothUrlButton = screen.getByTestId('booth-url-tooltip')
    await userEvent.hover(boothUrlButton)
  },
}
