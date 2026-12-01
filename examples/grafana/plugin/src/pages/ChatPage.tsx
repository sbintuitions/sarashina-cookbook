import React from 'react';
import { PluginPage } from '@grafana/runtime';
import { ChatView } from '../components/ChatView';
import { getSidebarAgentChat } from '../components/chatSession';
import { consumeHandoff } from '../utils/handoff';

export default function ChatPage() {
  const [handoff] = React.useState(consumeHandoff);

  return <PluginPage>
    <ChatView handoff={handoff} session={getSidebarAgentChat()} />
  </PluginPage>;
}
