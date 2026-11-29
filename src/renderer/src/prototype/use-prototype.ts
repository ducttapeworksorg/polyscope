// PROTOTYPE (#134), never merged: opens hard-coded Message lists and Messages in tabs, from window.__prototype.

import { useEffect, type Dispatch, type SetStateAction } from 'react'
import type { SourceInfo } from '@shared/core-api'
import { openTab, openToSide, pinTab, reopenTab, type OpenTab, type Workspace } from '../workspace'
import { fakeMessages, type FakeMessage, type MessageContent, type MessageListContent } from './messages'

declare global {
  interface Window {
    __prototype?: { openQueue(options?: { environmentOf?: string; toSide?: boolean }): void }
  }
}

const all = fakeMessages(1_284)

export function usePrototypeMessages(setWorkspace: Dispatch<SetStateAction<Workspace>>, sources: SourceInfo[]) {
  useEffect(() => {
    window.__prototype = {
      openQueue({ environmentOf, toSide = true } = {}) {
        const environmentId = sources.find((s) => s.name === environmentOf)?.environmentId
        const source = { id: 'proto-mq', name: 'Orders (IBM MQ · QM1)', type: 'dockerLogs', context: 'default', auth: 'agent', keyFile: '', passphraseSet: false, passwordSet: false, ...(environmentId && { environmentId }) } as unknown as SourceInfo
        const file: MessageListContent = { view: 'messageList', of: 'queue', path: 'queues/ORDERS.IN', name: 'ORDERS.IN', depth: all.length, peekedAt: new Date().toISOString(), messages: all, shown: 100 }
        const tab = { key: 'proto-mq:queue:ORDERS.IN', source, file }
        setWorkspace((ws) => pinTab((toSide ? openToSide : openTab)(ws, tab), tab.key))
      }
    }
  }, [sources])

  return {
    openMessage(tab: OpenTab, message: FakeMessage, pinned: boolean) {
      if (tab.file.view !== 'messageList') return
      const file: MessageContent = { view: 'message', path: `${tab.file.path}/${message.id}`, name: `…${message.id.slice(-8)}`, queue: tab.file.name, message, peekedAt: tab.file.peekedAt }
      setWorkspace((ws) => openTab(ws, { key: `proto-mq:message:${tab.file.name}:${message.id}`, source: tab.source, file }, { pinned }))
    },
    loadMore(tab: OpenTab) {
      if (tab.file.view !== 'messageList') return
      setWorkspace((ws) => reopenTab(ws, tab.key, { ...(tab.file as MessageListContent), shown: (tab.file as MessageListContent).shown + 100 }))
    },
    refresh(tab: OpenTab) {
      if (tab.file.view !== 'messageList') return
      setWorkspace((ws) => reopenTab(ws, tab.key, { ...(tab.file as MessageListContent), shown: 100, peekedAt: new Date().toISOString() }))
    }
  }
}
