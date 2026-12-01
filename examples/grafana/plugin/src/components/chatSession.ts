import { createAgentChat, type AgentChatSession } from './useAgentChat';

let session: AgentChatSession | undefined;

/** Created lazily; hiding or unmounting the drawer never destroys this retained session. */
export function getSidebarAgentChat(): AgentChatSession {
  session ??= createAgentChat();
  return session;
}
