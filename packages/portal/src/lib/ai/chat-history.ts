// The earlier conversation the model is given with a new chat message.
//
// It is rebuilt from the stored messages, never taken from the browser. Only
// the person's own messages are read, oldest first, and:
//   - the message just stored is left out by its id (it is sent as the new
//     turn), not by its text, so an earlier "yes" is not lost when the person
//     writes "yes" again;
//   - a turn that failed is stored as `__error__: …` for diagnosis and is not
//     shown to the model as something the assistant said;
//   - a message that was only attachments keeps their addresses, which is all
//     the model can use of an earlier picture;
//   - the history starts with the person, and two messages in a row from the
//     same side are joined, as the model's API expects.

import type { ChatMessage } from '@typeroll/shared';

export interface ChatHistoryMessage { role: 'user' | 'assistant'; content: string }

const ERROR_PREFIX = '__error__:';

function text(message: ChatMessage): string {
  const attached = (message.attachments ?? [])
    .filter(attachment => typeof attachment?.cdn_url === 'string' && attachment.cdn_url)
    .map(attachment => `[Attached image: ${attachment.cdn_url}${attachment.filename ? ` (filename: ${attachment.filename})` : ''}]`);
  return [(message.content ?? '').trim(), ...attached].filter(Boolean).join('\n');
}

export function chatHistory(
  messages: readonly ChatMessage[],
  options: { userId: string; exceptId?: string; turns: number },
): ChatHistoryMessage[] {
  const own = messages
    .filter(message => message.user_id === options.userId && message.id !== options.exceptId)
    .filter(message => message.role === 'user' || message.role === 'assistant')
    .filter(message => !(message.role === 'assistant' && (message.content ?? '').startsWith(ERROR_PREFIX)))
    .sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
    .map(message => ({ role: message.role as 'user' | 'assistant', content: text(message) }))
    .filter(message => message.content)
    .slice(-options.turns);
  const history: ChatHistoryMessage[] = [];
  for (const message of own) {
    const last = history[history.length - 1];
    if (!last && message.role === 'assistant') continue;
    if (last?.role === message.role) last.content = `${last.content}\n\n${message.content}`;
    else history.push({ ...message });
  }
  return history;
}
