/// <reference types="vite/client" />

declare module 'virtual:konoasset-plus' {
  export default function startPlus(getBridgeIpc: () => object | null): void
}
